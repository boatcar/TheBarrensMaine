import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";
import {
  MAX_PAYMENT_BODY_BYTES,
  validatePaymentPayload,
} from "../_shared/validation.ts";

const ALLOWED_METHODS = "POST, OPTIONS";
const SQUARE_API_VERSION = "2026-09-16";
const STATEMENT_DESCRIPTOR = "THE BARRENS";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const squareAccessToken = (Deno.env.get("SQUARE_ACCESS_TOKEN") ?? "").trim();
const squareLocationId = (Deno.env.get("SQUARE_LOCATION_ID") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "")
  .trim()
  .toLowerCase();
const squareBaseUrl = squareEnvironment === "sandbox"
  ? "https://connect.squareupsandbox.com"
  : "https://connect.squareup.com";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

type PendingReservation = {
  id: string;
  total_cents: number;
  customer_email: string;
  tier_type: "standard" | "private_standard" | "private_presale";
  status: "held";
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

function deriveIdempotencyKey(reservationId: string) {
  return `payment-${reservationId}`;
}

async function squareRequest(path: string, init: RequestInit) {
  return await fetch(`${squareBaseUrl}${path}`, {
    ...init,
    headers: {
      "Authorization": `Bearer ${squareAccessToken}`,
      "Content-Type": "application/json",
      "Square-Version": SQUARE_API_VERSION,
      ...init.headers,
    },
  });
}

async function preservePendingHold(reservationId: string) {
  const { error } = await supabase.rpc("preserve_payment_hold", {
    requested_reservation_id: reservationId,
  });
  if (error) throw error;
}

async function beginReservationPayment(reservationId: string) {
  const { data, error } = await supabase.rpc("begin_reservation_payment", {
    requested_reservation_id: reservationId,
  });
  if (error) throw error;
  return data === true;
}

async function markPaymentIssue(reservationId: string) {
  const { error } = await supabase.rpc("mark_payment_issue", {
    requested_reservation_id: reservationId,
  });
  if (error) throw error;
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
    !supabaseUrl || !serviceRoleKey || !squareAccessToken || !squareLocationId
  ) {
    return jsonResponse({ error: "Payments are not configured." }, 503, origin);
  }
  if (!["sandbox", "production"].includes(squareEnvironment)) {
    return jsonResponse(
      { error: "Payment environment is not configured correctly." },
      503,
      origin,
    );
  }

  const validation = validatePaymentPayload(await readJsonBody(request));
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400, origin);
  }
  const { reservation_id, source_id, verification_token } = validation.value;

  const { data: reservation, error: reservationError } = await supabase.rpc(
    "get_pending_reservation",
    { requested_reservation_id: reservation_id },
  ).single<PendingReservation>();
  if (reservationError || !reservation) {
    return jsonResponse(
      { error: "This reservation hold has expired or is unavailable." },
      409,
      origin,
    );
  }
  let paymentLeaseStarted = false;
  try {
    paymentLeaseStarted = await beginReservationPayment(reservation.id);
  } catch (error) {
    console.error("Payment lease could not be started", error);
    return jsonResponse(
      { error: "Payments are temporarily unavailable." },
      503,
      origin,
    );
  }
  if (!paymentLeaseStarted) {
    return jsonResponse(
      { error: "This reservation hold has expired or is unavailable." },
      409,
      origin,
    );
  }

  try {
    const createResponse = await squareRequest("/v2/payments", {
      method: "POST",
      body: JSON.stringify({
        source_id,
        verification_token,
        idempotency_key: deriveIdempotencyKey(reservation.id),
        amount_money: {
          amount: reservation.total_cents,
          currency: "USD",
        },
        autocomplete: false,
        location_id: squareLocationId,
        reference_id: reservation.id,
        buyer_email_address: reservation.customer_email,
        statement_description_identifier: STATEMENT_DESCRIPTOR,
        note: reservation.tier_type === "standard"
          ? "U Pick Field Reservation"
          : "Private Barrens Pass",
      }),
    });
    const createResult = await createResponse.json();

    if (!createResponse.ok || !createResult.payment?.id) {
      const squareErrors = createResult.errors ?? [];
      console.error("Square payment authorization failed", {
        environment: squareEnvironment,
        httpStatus: createResponse.status,
        errors: squareErrors,
      });
      if (![400, 401, 402, 403, 422].includes(createResponse.status)) {
        await preservePendingHold(reservation.id);
        return jsonResponse(
          { error: "Payment status is being verified. Please do not retry." },
          503,
          origin,
        );
      }
      await markPaymentIssue(reservation.id);
      return jsonResponse(
        {
          error: "Payment was declined or could not be completed.",
          ...(squareEnvironment === "sandbox" && squareErrors[0]
            ? {
              square_error: {
                category: squareErrors[0].category,
                code: squareErrors[0].code,
                detail: squareErrors[0].detail,
              },
            }
            : {}),
        },
        402,
        origin,
      );
    }

    const authorizedPayment = createResult.payment;
    const riskLevel = authorizedPayment.risk_evaluation?.risk_level ??
      "UNKNOWN";
    if (riskLevel === "HIGH") {
      const cancelResponse = await squareRequest(
        `/v2/payments/${encodeURIComponent(authorizedPayment.id)}/cancel`,
        { method: "POST", body: "{}" },
      );
      if (!cancelResponse.ok) {
        console.error(
          "High-risk payment authorization could not be cancelled",
          {
            reservationId: reservation.id,
            paymentId: authorizedPayment.id,
            httpStatus: cancelResponse.status,
          },
        );
        await preservePendingHold(reservation.id);
        return jsonResponse(
          { error: "Payment requires manual review. Please contact us." },
          503,
          origin,
        );
      }
      await markPaymentIssue(reservation.id);
      return jsonResponse(
        { error: "Payment could not be approved." },
        402,
        origin,
      );
    }

    const completeResponse = await squareRequest(
      `/v2/payments/${encodeURIComponent(authorizedPayment.id)}/complete`,
      { method: "POST", body: "{}" },
    );
    const completeResult = await completeResponse.json();
    if (
      !completeResponse.ok || completeResult.payment?.status !== "COMPLETED"
    ) {
      console.error("Square payment completion is pending", {
        reservationId: reservation.id,
        paymentId: authorizedPayment.id,
        httpStatus: completeResponse.status,
        status: completeResult.payment?.status,
      });
      await preservePendingHold(reservation.id);
      return jsonResponse(
        { error: "Payment status is being verified. Please do not retry." },
        503,
        origin,
      );
    }

    await preservePendingHold(reservation.id);
    return jsonResponse(
      {
        reservation_id: reservation.id,
        receipt_url: completeResult.payment.receipt_url ?? null,
        arrival_address: "6 Blueberry Lane, Stockton Springs, Maine",
        status: "processing",
        message: "Payment received. Signed webhook confirmation is pending.",
      },
      202,
      origin,
    );
  } catch (error) {
    console.error("Square payment request failed", error);
    try {
      await preservePendingHold(reservation.id);
    } catch (holdError) {
      console.error("Payment hold could not be preserved", holdError);
    }
    return jsonResponse(
      { error: "Payment status is being verified. Please do not retry." },
      503,
      origin,
    );
  }
});
