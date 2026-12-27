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
  validateUpickAlertJoinPayload,
} from "../_shared/validation.ts";
import {
  buildConfirmationEmail,
  buildQueueEmail,
  sendEmail,
  siteUrl,
} from "../_shared/upick-alerts.ts";

const ALLOWED_METHODS = "POST, OPTIONS";
const TURNSTILE_ACTION = "upick_alerts";
const IP_LIMIT = { maxHits: 10, window: "15 minutes" };
const EMAIL_LIMIT = { maxHits: 5, window: "1 hour" };
const WAVE_LABELS: Record<string, string> = {
  "06:00": "6 AM",
  "09:00": "9 AM",
  "12:00": "12 PM",
  "15:00": "3 PM",
  "18:00": "6 PM",
  any: "Any time",
};
const MAX_DAYS_AHEAD = 730;
// Season window for queue selections; update each season.
const SEASON_START = "2027-08-01";
const SEASON_END = "2027-08-31";
const SUCCESS_MESSAGE =
  "You're on the list. We'll email you when spots open. Alerts are first-come, first-served and don't hold a spot.";
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "").trim();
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

const sandboxTurnstileHostnames = (
  Deno.env.get("TURNSTILE_ALLOWED_HOSTNAMES") ?? ""
)
  .split(",")
  .map((value) => hostnameFrom(value.trim()))
  .filter((hostname): hostname is string => Boolean(hostname));
const allowedTurnstileHostnames = new Set<string>(
  [
    hostnameFrom(siteUrl),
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
    console.error("U Pick alerts Turnstile verification failed", error);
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

function preferredDateIsInRange(isoDate: string) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
  }).format(new Date());
  const latest = new Date(`${today}T00:00:00Z`);
  latest.setUTCDate(latest.getUTCDate() + MAX_DAYS_AHEAD);
  return isoDate >= today && isoDate <= latest.toISOString().slice(0, 10);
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
    allowedTurnstileHostnames.size === 0
  ) {
    return jsonResponse({ error: "Waitlist is not configured." }, 503, origin);
  }

  const validation = validateUpickAlertJoinPayload(await readJsonBody(request));
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400, origin);
  }
  const payload = validation.value;
  if (
    payload.selections.some((entry) =>
      entry.date < SEASON_START || entry.date > SEASON_END ||
      new Date(entry.date + "T12:00:00Z").getUTCDay() === 0
    )
  ) {
    return jsonResponse({ error: "Please choose Monday through Saturday in August 2027." }, 400, origin);
  }
  if (
    payload.preferred_date && !preferredDateIsInRange(payload.preferred_date)
  ) {
    return jsonResponse({ error: "Preferred date is invalid." }, 400, origin);
  }

  const clientIp = clientIpFrom(request);
  if (!await verifyTurnstile(payload.turnstile_token, clientIp)) {
    return jsonResponse(
      { error: "Bot verification failed. Please refresh and try again." },
      400,
      origin,
    );
  }

  try {
    const checks = [
      consumeRateLimit(
        await hashBucketKey("upick-alerts-email", payload.email, rateLimitSalt),
        EMAIL_LIMIT.maxHits,
        EMAIL_LIMIT.window,
      ),
    ];
    if (clientIp) {
      checks.push(
        consumeRateLimit(
          await hashBucketKey("upick-alerts-ip", clientIp, rateLimitSalt),
          IP_LIMIT.maxHits,
          IP_LIMIT.window,
        ),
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
    console.error("U Pick alerts rate limit failed", error);
    return jsonResponse(
      { error: "Waitlist is temporarily unavailable." },
      503,
      origin,
    );
  }

  if (payload.selections.length > 0) {
    const specific = payload.selections.filter((e) => e.wave_time !== "any");
    const anyTime = payload.selections.filter((e) => e.wave_time === "any");
    let queueError: { code?: string } | null = null;
    if (specific.length > 0) {
      const { error } = await supabase.from("waitlist").upsert(
        specific.map((entry) => ({
          name: payload.name,
          email: payload.email,
          pass_type: payload.pass_type,
          target_date: entry.date,
          wave_time: entry.wave_time,
        })),
        {
          onConflict: "email,pass_type,target_date,wave_time",
          ignoreDuplicates: true,
        },
      );
      queueError = error;
    }
    // Any-time rows have a NULL wave_time, which upsert conflict targets can't
    // match; a unique violation just means the guest is already queued.
    for (const entry of anyTime) {
      if (queueError) break;
      const { error } = await supabase.from("waitlist").insert({
        name: payload.name,
        email: payload.email,
        pass_type: payload.pass_type,
        target_date: entry.date,
        wave_time: null,
      });
      if (error && error.code !== "23505") queueError = error;
    }
    if (queueError) {
      console.error("Waitlist queue insert failed", { code: queueError.code });
      return jsonResponse(
        { error: "Waitlist signup could not be saved." },
        500,
        origin,
      );
    }
    try {
      const entries = [];
      let leaveToken: string | undefined;
      for (const entry of payload.selections) {
        let rowsQuery = supabase
          .from("waitlist")
          .select("email, leave_token")
          .eq("pass_type", payload.pass_type)
          .eq("target_date", entry.date);
        rowsQuery = entry.wave_time === "any"
          ? rowsQuery.is("wave_time", null)
          : rowsQuery.eq("wave_time", entry.wave_time);
        const { data: rows, error: rowsError } = await rowsQuery
          .order("created_at", { ascending: true })
          .order("id", { ascending: true });
        if (rowsError || !rows) throw rowsError ?? new Error("no rows");
        const index = rows.findIndex((row) => row.email === payload.email);
        if (index >= 0 && !leaveToken) leaveToken = rows[index].leave_token;
        entries.push({
          date: entry.date,
          waveLabel: WAVE_LABELS[entry.wave_time] ?? entry.wave_time,
          position: index + 1,
          total: rows.length,
        });
      }
      const sent = await sendEmail(
        buildQueueEmail(
          payload.email,
          payload.name ?? "there",
          payload.pass_type,
          entries,
          leaveToken,
        ),
        `waitlist-queue-${await hashBucketKey("queue-email", payload.email + JSON.stringify(entries), rateLimitSalt)}-${Date.now()}`,
      );
      if (!sent) console.error("Queue position email was not sent");
    } catch (queueEmailError) {
      console.error("Queue position email failed", queueEmailError);
    }    return jsonResponse({
      success: true,
      message:
        "You're in the queue for each date and time you chose. We've emailed you your place in line for each one.",
    }, 200, origin);
  }
  let signup: { id: string; unsubscribe_token: string } | null = null;
  const { data: inserted, error } = await supabase
    .from("upick_alerts")
    .insert({
      email: payload.email,
      pass_type: payload.pass_type,
      preferred_date: payload.preferred_date,
    })
    .select("id, unsubscribe_token")
    .single();

  if (!error) {
    signup = inserted;
  } else if (error.code === "23505") {
    // Already on the list: answer identically, but let a previously
    // unsubscribed address opt back in.
    let reactivate = supabase
      .from("upick_alerts")
      .update({ status: "active" })
      .eq("email", payload.email)
      .eq("pass_type", payload.pass_type)
      .eq("status", "unsubscribed");
    reactivate = payload.preferred_date
      ? reactivate.eq("preferred_date", payload.preferred_date)
      : reactivate.is("preferred_date", null);
    const { data: reactivated } = await reactivate
      .select("id, unsubscribe_token")
      .maybeSingle();
    signup = reactivated ?? null;
  } else {
    console.error("U Pick alerts insert failed", { code: error.code });
    return jsonResponse(
      { error: "Waitlist signup could not be saved." },
      500,
      origin,
    );
  }

  if (signup) {
    try {
      const sent = await sendEmail(
        buildConfirmationEmail(
          payload.email,
          payload.pass_type,
          payload.preferred_date,
          signup.unsubscribe_token,
        ),
        `upick-alert-confirm-${signup.id}-${Date.now()}`,
      );
      if (!sent) console.error("U Pick alerts confirmation was not sent");
    } catch (emailError) {
      console.error("U Pick alerts confirmation failed", emailError);
    }
  }

  return jsonResponse({ success: true, message: SUCCESS_MESSAGE }, 200, origin);
});
