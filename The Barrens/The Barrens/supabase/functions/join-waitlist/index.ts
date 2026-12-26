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
  validateWaitlistPayload,
} from "../_shared/validation.ts";

const ALLOWED_METHODS = "POST, OPTIONS";
const TURNSTILE_ACTION = "reservation_waitlist";
const IP_LIMIT = { maxHits: 10, window: "15 minutes" };
const EMAIL_LIMIT = { maxHits: 5, window: "1 hour" };
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "").trim();
const siteUrl = (Deno.env.get("SITE_URL") ?? "").trim();
const rateLimitSalt = (Deno.env.get("RATE_LIMIT_SALT") ?? "").trim() ||
  serviceRoleKey;
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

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

async function verifyTurnstile(token: string, remoteIp: string | null) {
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
    console.error("Waitlist Turnstile verification failed", error);
    return false;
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

function maineWaveParts(value: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}`,
  };
}

function sameInstant(first: unknown, second: string) {
  return typeof first === "string" &&
    new Date(first).getTime() === new Date(second).getTime();
}

function waveIsSoldOut(
  availability: unknown,
  passType: "standard" | "private",
  waveStartsAt: string,
) {
  if (!availability || typeof availability !== "object") return false;
  const data = availability as Record<string, unknown>;
  const slots = Array.isArray(data.slots) ? data.slots : [];
  const privateBooked = Array.isArray(data.privateBookedWaves)
    ? data.privateBookedWaves.some((value) => sameInstant(value, waveStartsAt))
    : false;
  const standardBooked = Array.isArray(data.standardBookedWaves)
    ? data.standardBookedWaves.some((value) => sameInstant(value, waveStartsAt))
    : false;
  const hasOpenStandardSlot = slots.some((slot) => {
    if (!slot || typeof slot !== "object") return false;
    const row = slot as Record<string, unknown>;
    return row.experience === "standard" &&
      sameInstant(row.wave_starts_at, waveStartsAt);
  });

  if (passType === "private") {
    return privateBooked || standardBooked;
  }
  return privateBooked || (standardBooked && !hasOpenStandardSlot);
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
    !supabaseUrl || !serviceRoleKey || !turnstileSecret ||
    !["sandbox", "production"].includes(squareEnvironment) ||
    allowedTurnstileHostnames.size === 0
  ) {
    return jsonResponse({ error: "Waitlist is not configured." }, 503, origin);
  }

  const validation = validateWaitlistPayload(await readJsonBody(request));
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400, origin);
  }
  const payload = validation.value;
  const waveParts = maineWaveParts(payload.wave_starts_at);
  if (
    waveParts.date !== payload.target_date ||
    waveParts.time !== payload.wave_time
  ) {
    return jsonResponse({ error: "Waitlist wave is invalid." }, 400, origin);
  }

  const clientIp = clientIpFrom(request);
  if (!await verifyTurnstile(payload.turnstile_token, clientIp)) {
    return jsonResponse(
      { error: "Bot verification failed. Please refresh and try again." },
      400,
      origin,
    );
  }

  const emailBucket = await hashBucketKey(
    "waitlist-email",
    payload.email,
    rateLimitSalt,
  );
  const ipBucket = clientIp
    ? await hashBucketKey("waitlist-ip", clientIp, rateLimitSalt)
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
    console.error("Waitlist rate limit failed", error);
    return jsonResponse(
      { error: "Waitlist is temporarily unavailable." },
      503,
      origin,
    );
  }

  const { data: availability, error: availabilityError } = await supabase.rpc(
    "get_reservation_availability",
  );
  if (availabilityError) {
    console.error("Waitlist availability check failed", {
      code: availabilityError.code,
    });
    return jsonResponse(
      { error: "Waitlist is temporarily unavailable." },
      503,
      origin,
    );
  }
  if (
    !waveIsSoldOut(
      availability,
      payload.pass_type,
      payload.wave_starts_at,
    )
  ) {
    return jsonResponse(
      { error: "This window has availability. Please book it directly." },
      409,
      origin,
    );
  }

  const { error } = await supabase.from("waitlist").insert({
    name: payload.name,
    email: payload.email,
    pass_type: payload.pass_type,
    target_date: payload.target_date,
    wave_time: payload.wave_time,
  });
  if (error && error.code !== "23505") {
    console.error("Waitlist insert failed", { code: error.code });
    return jsonResponse(
      { error: "Waitlist signup could not be saved." },
      500,
      origin,
    );
  }

  return jsonResponse(
    {
      success: true,
      message: "You're on the waitlist. We'll email if this window opens.",
    },
    200,
    origin,
  );
});
