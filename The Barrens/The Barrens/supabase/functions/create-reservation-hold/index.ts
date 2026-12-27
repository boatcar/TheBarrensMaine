import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";
import { verifyPresaleInvite } from "../_shared/invite.ts";
import {
  clientIpFrom,
  hashBucketKey,
  MAX_PAYMENT_BODY_BYTES,
  validateReservationHoldPayload,
} from "../_shared/validation.ts";

const ALLOWED_METHODS = "POST, OPTIONS";
const IP_LIMIT = { maxHits: 10, window: "15 minutes" };
const EMAIL_LIMIT = { maxHits: 6, window: "1 hour" };

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "").trim();
const siteUrl = (Deno.env.get("SITE_URL") ?? "").trim();
const inviteSecret = (Deno.env.get("PRIVATE_PASS_INVITE_JWT_SECRET") ?? "")
  .trim();
const rateLimitSalt = (Deno.env.get("RATE_LIMIT_SALT") ?? "").trim() ||
  serviceRoleKey;
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});
const TURNSTILE_ACTION = "reservation_hold";

function hostnameFrom(value: string) {
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

const primaryTurnstileHostname = hostnameFrom(siteUrl);
const sandboxTurnstileHostnames = (
  Deno.env.get("TURNSTILE_ALLOWED_HOSTNAMES") ?? ""
)
  .split(",")
  .map((value) => hostnameFrom(value.trim()))
  .filter((hostname): hostname is string => Boolean(hostname));
const allowedTurnstileHostnames = new Set<string>(
  [
    primaryTurnstileHostname,
    ...(squareEnvironment === "sandbox" ? sandboxTurnstileHostnames : []),
  ].filter((hostname): hostname is string => Boolean(hostname)),
);

type HeldReservation = {
  id: string;
  total_cents: number;
  customer_email: string;
  tier_type: "standard" | "private_standard" | "private_presale";
  hold_expires_at: string;
};

function corsHeaders(origin: string | null) {
  return sharedCorsHeaders(origin, ALLOWED_METHODS);
}

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return sharedJsonResponse(body, status, origin, ALLOWED_METHODS);
}

async function readJsonBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_PAYMENT_BODY_BYTES) return null;
  const rawBody = await request.text();
  if (rawBody.length > MAX_PAYMENT_BODY_BYTES) return null;
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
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

async function verifyTurnstile(token: string, remoteIp: string | null) {
  if (!turnstileSecret || !token) return false;
  const body = new URLSearchParams({
    secret: turnstileSecret,
    response: token,
  });
  if (remoteIp) body.set("remoteip", remoteIp);
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body },
    );
    if (!response.ok) return false;
    const result = await response.json();
    return result.success === true &&
      result.action === TURNSTILE_ACTION &&
      typeof result.hostname === "string" &&
      allowedTurnstileHostnames.has(result.hostname.toLowerCase());
  } catch (error) {
    console.error("Turnstile verification failed", error);
    return false;
  }
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405, origin);
  }
  if (!isOriginConfigured() || !isAllowedOrigin(origin)) {
    return jsonResponse({ error: "Origin not allowed." }, 403, origin);
  }
  if (
    !supabaseUrl || !serviceRoleKey || !turnstileSecret ||
    !["sandbox", "production"].includes(squareEnvironment) ||
    allowedTurnstileHostnames.size === 0
  ) {
    return jsonResponse(
      { error: "Reservations are not configured." },
      503,
      origin,
    );
  }

  const validation = validateReservationHoldPayload(
    await readJsonBody(request),
  );
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400, origin);
  }
  const payload = validation.value;
  const clientIp = clientIpFrom(request);

  if (!await verifyTurnstile(payload.turnstile_token, clientIp)) {
    return jsonResponse(
      { error: "Bot verification failed. Please refresh and try again." },
      400,
      origin,
    );
  }

  const emailBucket = await hashBucketKey(
    "email",
    payload.guest_email,
    rateLimitSalt,
  );
  const ipBucket = clientIp
    ? await hashBucketKey("ip", clientIp, rateLimitSalt)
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
        { error: "Too many attempts. Please wait and try again." },
        429,
        origin,
      );
    }
  } catch (error) {
    console.error("Reservation rate limit failed", error);
    return jsonResponse(
      { error: "Reservations are temporarily unavailable." },
      503,
      origin,
    );
  }

  let inviteJti: string | null = null;
  let inviteEmail: string | null = null;
  if (payload.tier_type === "private_presale") {
    if (!inviteSecret || !payload.invite_token) {
      return jsonResponse(
        { error: "Presale invitations are not configured." },
        503,
        origin,
      );
    }
    const invite = await verifyPresaleInvite(
      payload.invite_token,
      inviteSecret,
    );
    if (!invite) {
      return jsonResponse(
        { error: "This presale invitation is invalid or expired." },
        403,
        origin,
      );
    }
    if (invite.email && invite.email !== payload.guest_email) {
      return jsonResponse(
        { error: "This invitation was issued to a different email address." },
        403,
        origin,
      );
    }
    inviteJti = invite.jti;
    inviteEmail = invite.email;
  }

  const { data: reservation, error } = await supabase.rpc(
    "create_reservation_hold",
    {
      requested_slot_id: payload.slot_id,
      requested_tier_type: payload.tier_type,
      requested_customer_name: payload.guest_name,
      requested_customer_email: payload.guest_email,
      requested_contact_postal_code: payload.guest_postal_code,
      requested_client_ip_hash: ipBucket,
      requested_adult_count: payload.adult_count,
      requested_child_count: payload.child_count,
      requested_vehicle_type: payload.vehicle_type,
      requested_invite_jti: inviteJti,
      requested_invite_email: inviteEmail,
    },
  ).single<HeldReservation>();

  if (error || !reservation) {
    const message = error?.message ?? "";
    const conflict = message.includes("SLOT_UNAVAILABLE") ||
      message.includes("PRESALE_SOLD_OUT") ||
      message.includes("INVALID_OR_USED_INVITE") ||
      message.includes("ACTIVE_HOLD_EXISTS") ||
      message.includes("WAITLIST_EMAIL_MISMATCH") ||
      error?.code === "23505";
    console.error("Reservation hold failed", {
      code: error?.code,
      message,
    });
    return jsonResponse(
      {
        error: message.includes("INVALID_OR_USED_INVITE")
          ? "This presale invitation has already been used or is invalid."
          : message.includes("PRESALE_SOLD_OUT")
          ? "The Private Pass presale is sold out."
          : message.includes("ACTIVE_HOLD_EXISTS")
          ? "You already have an active reservation hold. Please complete it or wait for it to expire."
          : message.includes("WAITLIST_EMAIL_MISMATCH")
          ? "This spot is reserved for the email address that received the waitlist offer. Please enter that exact email address."
          : conflict
          ? "That reservation is no longer available."
          : "We could not hold this reservation.",
      },
      conflict ? 409 : 400,
      origin,
    );
  }

  return jsonResponse(
    {
      reservation_id: reservation.id,
      amount: (reservation.total_cents / 100).toFixed(2),
      currency: "USD",
      expires_at: reservation.hold_expires_at,
    },
    201,
    origin,
  );
});
