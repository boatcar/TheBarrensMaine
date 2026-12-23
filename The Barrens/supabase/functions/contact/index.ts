import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";
import {
  clientIpFrom,
  hashBucketKey,
  MAX_PAYMENT_BODY_BYTES,
  validateContactPayload,
} from "../_shared/validation.ts";

const ALLOWED_METHODS = "POST, OPTIONS";
const IP_LIMIT = { maxHits: 10, window: "15 minutes" };
const EMAIL_LIMIT = { maxHits: 5, window: "1 hour" };
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "")
  .trim();
const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const resendFromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
const contactToEmail = (Deno.env.get("CONTACT_TO_EMAIL") ?? "").trim();
const rateLimitSalt = (Deno.env.get("RATE_LIMIT_SALT") ?? "").trim() ||
  serviceRoleKey;
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return sharedJsonResponse(body, status, origin, ALLOWED_METHODS);
}

async function readJsonBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_PAYMENT_BODY_BYTES) return null;
  const body = await request.text();
  if (body.length > MAX_PAYMENT_BODY_BYTES) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function verifyTurnstile(
  token: string,
  remoteIp: string | null,
  idempotencyKey: string,
) {
  const body = new URLSearchParams({
    secret: turnstileSecret,
    response: token,
    idempotency_key: idempotencyKey,
  });
  if (remoteIp) body.set("remoteip", remoteIp);
  const response = await fetch(
    "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    { method: "POST", body },
  );
  if (!response.ok) return false;
  const result = await response.json();
  return result.success === true && result.action === "contact";
}

async function consumeRateLimit(
  bucket: string,
  maxHits: number,
  window: string,
) {
  const { data, error } = await supabase.rpc("consume_rate_limit", {
    requested_bucket: bucket,
    requested_max_hits: maxHits,
    requested_window: window,
  });
  if (error) throw error;
  return data === true;
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[character] ?? character,
  );
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: sharedCorsHeaders(origin, ALLOWED_METHODS),
    });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, origin);
  }
  if (!isOriginConfigured() || !isAllowedOrigin(origin)) {
    return jsonResponse({ error: "Origin not allowed." }, 403, origin);
  }
  if (
    !supabaseUrl || !serviceRoleKey || !turnstileSecret || !resendApiKey ||
    !resendFromEmail || !contactToEmail
  ) {
    return jsonResponse(
      { error: "Contact delivery is not configured." },
      503,
      origin,
    );
  }

  const validation = validateContactPayload(await readJsonBody(request));
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400, origin);
  }
  const payload = validation.value;
  const clientIp = clientIpFrom(request);

  if (
    !await verifyTurnstile(
      payload.turnstile_token,
      clientIp,
      payload.submission_id,
    )
  ) {
    return jsonResponse(
      { error: "Bot verification failed. Please refresh and try again." },
      400,
      origin,
    );
  }

  const emailBucket = await hashBucketKey(
    "contact-email",
    payload.email,
    rateLimitSalt,
  );
  const ipBucket = clientIp
    ? await hashBucketKey("contact-ip", clientIp, rateLimitSalt)
    : null;
  try {
    const checks = [
      consumeRateLimit(emailBucket, EMAIL_LIMIT.maxHits, EMAIL_LIMIT.window),
    ];
    if (ipBucket) {
      checks.push(
        consumeRateLimit(ipBucket, IP_LIMIT.maxHits, IP_LIMIT.window),
      );
    }
    if (!(await Promise.all(checks)).every(Boolean)) {
      return jsonResponse(
        { error: "Too many messages. Please wait and try again." },
        429,
        origin,
      );
    }
  } catch (error) {
    console.error("Contact rate limit failed", error);
    return jsonResponse(
      { error: "Contact delivery is temporarily unavailable." },
      503,
      origin,
    );
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `contact-${payload.submission_id}`,
    },
    body: JSON.stringify({
      from: resendFromEmail,
      to: [contactToEmail],
      reply_to: payload.email,
      subject: `Website message from ${payload.name}`,
      text:
        `Name: ${payload.name}\nEmail: ${payload.email}\n\n${payload.message}`,
      html:
        `<p><strong>Name:</strong> ${escapeHtml(payload.name)}<br><strong>Email:</strong> ${
          escapeHtml(payload.email)
        }</p><p>${escapeHtml(payload.message).replaceAll("\n", "<br>")}</p>`,
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.id !== "string") {
    console.error("Contact email delivery failed", {
      httpStatus: response.status,
    });
    return jsonResponse(
      { error: "Your message could not be delivered. Please try again." },
      502,
      origin,
    );
  }

  return jsonResponse({ success: true }, 200, origin);
});
