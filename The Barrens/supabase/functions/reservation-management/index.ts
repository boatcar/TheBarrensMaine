import { createClient, type User } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse,
} from "../_shared/cors.ts";

const ALLOWED_METHODS = "GET, POST, OPTIONS";
const SQUARE_API_VERSION = "2026-09-16";
const MAX_BODY_BYTES = 8_192;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "")
  .trim();
const squareAccessToken = (Deno.env.get("SQUARE_ACCESS_TOKEN") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "")
  .trim()
  .toLowerCase();
const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const resendFromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
const adminUserIds = new Set(
  (Deno.env.get("ADMIN_USER_IDS") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
);
const squareBaseUrl = squareEnvironment === "sandbox"
  ? "https://connect.squareupsandbox.com"
  : "https://connect.squareup.com";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

type RefundClaim = {
  reservation_id: string;
  square_payment_id: string;
  amount_cents: number;
  customer_name: string;
  customer_email: string;
  starts_at: string;
  already_requested: boolean;
};

function response(body: unknown, status: number, origin: string | null) {
  return jsonResponse(body, status, origin, ALLOWED_METHODS);
}

function hasAdminRole(user: User) {
  const role = user.app_metadata?.role;
  const roles = user.app_metadata?.roles;
  return role === "admin" ||
    (Array.isArray(roles) && roles.includes("admin")) ||
    adminUserIds.has(user.id.toLowerCase());
}

async function adminUser(request: Request) {
  const authorization = request.headers.get("Authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) return null;
  const { data, error } = await supabase.auth.getUser(match[1].trim());
  return !error && data.user && hasAdminRole(data.user) ? data.user : null;
}

async function readJsonBody(request: Request) {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) return null;
  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) return null;
  try {
    const body = JSON.parse(rawBody);
    return typeof body === "object" && body !== null && !Array.isArray(body)
      ? body as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function releaseClaim(reservationId: string, message: string) {
  const { error } = await supabase.rpc("release_reservation_refund_request", {
    requested_reservation_id: reservationId,
    requested_error: message,
  });
  if (error) {
    console.error("Refund claim could not be released", {
      reservationId,
      code: error.code,
    });
  }
}

async function recordNotification(
  reservationId: string,
  status: "delivered" | "failed",
  messageId: string | null,
  error: string | null,
) {
  const result = await supabase.rpc("record_refund_notification", {
    requested_reservation_id: reservationId,
    requested_status: status,
    requested_message_id: messageId,
    requested_error: error,
  });
  if (result.error) {
    console.error("Refund notification audit failed", {
      reservationId,
      code: result.error.code,
    });
  }
}

function formatMaineDateTime(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(value));
}

async function sendRefundEmail(claim: RefundClaim) {
  if (!resendApiKey || !resendFromEmail) {
    await recordNotification(
      claim.reservation_id,
      "failed",
      null,
      "Resend is not configured.",
    );
    return;
  }
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(claim.amount_cents / 100);
  const arrival = formatMaineDateTime(claim.starts_at);
  const request = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `reservation-refund-requested/${claim.reservation_id}`,
    },
    body: JSON.stringify({
      from: resendFromEmail,
      to: [claim.customer_email],
      subject: "Your refund from The Barrens is processing",
      text:
        `Hello ${claim.customer_name},\n\nYour cancellation request for ${arrival} was received and a full refund of ${amount} was submitted to Square. Your bank may take several business days to post it. The field time will be released when Square confirms the refund.\n\nThe Barrens`,
      html:
        `<p>Hello ${
          claim.customer_name.replace(/[&<>"']/g, "")
        },</p><p>Your cancellation request for <strong>${arrival}</strong> was received and a full refund of <strong>${amount}</strong> was submitted to Square.</p><p>Your bank may take several business days to post it. The field time will be released when Square confirms the refund.</p><p>The Barrens</p>`,
    }),
  });
  const payload = await request.json().catch(() => null);
  if (!request.ok || typeof payload?.id !== "string") {
    await recordNotification(
      claim.reservation_id,
      "failed",
      null,
      `Resend returned HTTP ${request.status}.`,
    );
    return;
  }
  await recordNotification(claim.reservation_id, "delivered", payload.id, null);
}

function publicError(message: string) {
  if (message.includes("REFUND_WINDOW_CLOSED")) {
    return {
      status: 409,
      error:
        "Online refunds close 72 hours before arrival. Please contact The Barrens for help.",
    };
  }
  if (
    message.includes("RESERVATION_NOT_FOUND") ||
    message.includes("INVALID_MANAGE_TOKEN")
  ) {
    return { status: 404, error: "Reservation link is invalid or expired." };
  }
  if (message.includes("PRIVATE_PASS_FINAL_SALE")) {
    return {
      status: 409,
      error:
        "Private Barrens Passes are final sale. You can transfer your pass or offer it to the waitlist instead.",
    };
  }
  if (message.includes("RESERVATION_NOT_REFUNDABLE")) {
    return {
      status: 409,
      error: "This reservation is not eligible for another refund.",
    };
  }
  return {
    status: 500,
    error: "The refund request could not be completed.",
  };
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders(origin, ALLOWED_METHODS),
    });
  }
  if (!isOriginConfigured() || !isAllowedOrigin(origin)) {
    return response({ error: "Origin not allowed." }, 403, origin);
  }
  if (
    !supabaseUrl || !serviceRoleKey || !squareAccessToken ||
    !["sandbox", "production"].includes(squareEnvironment)
  ) {
    return response({ error: "Refunds are not configured." }, 503, origin);
  }

  if (request.method === "GET") {
    const token = request.headers.get("X-Reservation-Token") ?? "";
    if (!TOKEN_PATTERN.test(token)) {
      return response({ error: "Reservation link is invalid." }, 400, origin);
    }
    const { data, error } = await supabase.rpc("get_managed_reservation", {
      requested_manage_token: token,
    });
    if (error) {
      console.error("Managed reservation lookup failed", { code: error.code });
      return response({ error: "Reservation could not be loaded." }, 500, origin);
    }
    if (!data) {
      return response({ error: "Reservation link is invalid or expired." }, 404, origin);
    }
    return response({ reservation: data }, 200, origin);
  }

  if (request.method !== "POST") {
    return response({ error: "Method not allowed." }, 405, origin);
  }
  const body = await readJsonBody(request);
  if (!body) return response({ error: "Request body is invalid." }, 400, origin);

  const reservationId = typeof body.reservation_id === "string"
    ? body.reservation_id
    : "";
  const token = typeof body.token === "string" ? body.token : "";
  const reason = typeof body.reason === "string"
    ? body.reason.trim()
    : "guest_cancellation";
  if (
    !UUID_PATTERN.test(reservationId) || reason.length < 1 ||
    reason.length > 200
  ) {
    return response({ error: "Cancellation request is invalid." }, 400, origin);
  }

  const actor = await adminUser(request);
  if (!actor && !TOKEN_PATTERN.test(token)) {
    return response({ error: "Reservation link is invalid." }, 401, origin);
  }
  const actorType = actor
    ? (reason === "weather_closure" ? "weather" : "staff")
    : "guest";
  const { data, error } = await supabase.rpc("begin_reservation_refund", {
    requested_reservation_id: reservationId,
    requested_manage_token: actor ? null : token,
    requested_actor_id: actor?.id ?? null,
    requested_actor_type: actorType,
    requested_reason: reason,
  }).single<RefundClaim>();
  if (error || !data) {
    const mapped = publicError(error?.message ?? "");
    return response({ error: mapped.error }, mapped.status, origin);
  }

  const squareResponse = await fetch(`${squareBaseUrl}/v2/refunds`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${squareAccessToken}`,
      "Content-Type": "application/json",
      "Square-Version": SQUARE_API_VERSION,
    },
    body: JSON.stringify({
      idempotency_key: `reservation-refund-${data.reservation_id}`,
      payment_id: data.square_payment_id,
      amount_money: { amount: data.amount_cents, currency: "USD" },
      reason: reason.slice(0, 192),
    }),
  });
  const squareResult = await squareResponse.json().catch(() => null);
  const squareRefund = squareResult?.refund;
  if (
    !squareResponse.ok ||
    typeof squareRefund?.id !== "string" ||
    squareRefund.payment_id !== data.square_payment_id ||
    typeof squareRefund.status !== "string" ||
    typeof squareRefund.updated_at !== "string" ||
    !Number.isSafeInteger(squareRefund.amount_money?.amount) ||
    squareRefund.amount_money.amount !== data.amount_cents
  ) {
    console.error("Square refund request failed", {
      reservationId,
      httpStatus: squareResponse.status,
      errors: squareResult?.errors,
    });
    await releaseClaim(reservationId, `Square HTTP ${squareResponse.status}`);
    return response(
      { error: "Square could not start the refund. No cancellation was made." },
      502,
      origin,
    );
  }

  const { data: reconciled, error: reconciliationError } = await supabase.rpc(
    "reconcile_square_refund",
    {
      requested_payment_id: squareRefund.payment_id,
      requested_refund_id: squareRefund.id,
      requested_refund_status: squareRefund.status,
      requested_refund_amount: squareRefund.amount_money.amount,
      requested_updated_at: squareRefund.updated_at,
    },
  );
  if (reconciliationError || !reconciled) {
    console.error("Accepted Square refund could not be recorded", {
      reservationId,
      refundId: squareRefund.id,
      code: reconciliationError?.code,
    });
    return response(
      {
        error:
          "Square accepted the refund, but its status could not be recorded yet. Please retry this request.",
      },
      500,
      origin,
    );
  }

  await sendRefundEmail(data);
  return response(
    {
      status: "refund_pending",
      reservation_id: reservationId,
      refund_id: squareRefund.id,
      message:
        "Your full refund is processing. The reservation will be released when Square confirms it.",
    },
    202,
    origin,
  );
});
