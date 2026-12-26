import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { processReservationEmailOutbox } from "../_shared/reservation-email-outbox.ts";
import { processRelinquishRefunds, processWaitlistClaims } from "../_shared/manage-pass.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "")
  .trim()
  .toLowerCase();
const signatureKey = (Deno.env.get("SQUARE_WEBHOOK_SIGNATURE_KEY") ?? "")
  .trim();
const notificationUrl = (Deno.env.get("SQUARE_WEBHOOK_NOTIFICATION_URL") ?? "")
  .trim();
const squareLocationId = (Deno.env.get("SQUARE_LOCATION_ID") ?? "").trim();
const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const resendFromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
const siteUrl = (Deno.env.get("SITE_URL") ?? "").trim().replace(/\/+$/, "");
const reservationManagementEnabled =
  (Deno.env.get("RESERVATION_MANAGEMENT_ENABLED") ?? "").trim() === "true";
const managementTokenSecret =
  (Deno.env.get("RESERVATION_MANAGEMENT_TOKEN_SECRET") ?? "").trim();

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

type SquareEvent = {
  event_id?: string;
  type?: string;
  created_at?: string;
  data?: {
    id?: string;
    object?: {
      payment?: Record<string, unknown>;
      refund?: Record<string, unknown>;
    };
  };
};

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function constantTimeEqual(left: string, right: string) {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let difference = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);

  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }

  return difference === 0;
}

async function verifySignature(rawBody: string, suppliedSignature: string) {
  const signingKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signatureKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signatureBytes = await crypto.subtle.sign(
    "HMAC",
    signingKey,
    new TextEncoder().encode(notificationUrl + rawBody),
  );
  const expectedSignature = btoa(
    String.fromCharCode(...new Uint8Array(signatureBytes)),
  );

  return constantTimeEqual(expectedSignature, suppliedSignature);
}

function stringValue(value: unknown) {
  return typeof value === "string" && value ? value : null;
}

function integerValue(value: unknown) {
  return Number.isSafeInteger(value) ? value as number : null;
}

function reservationId(value: unknown) {
  const candidate = stringValue(value);
  return candidate &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
        .test(candidate)
    ? candidate
    : null;
}

async function reconcilePayment(event: SquareEvent) {
  const payment = event.data?.object?.payment;
  if (!payment) throw new Error("Payment event has no payment object.");

  const paymentId = stringValue(payment.id);
  const paymentStatus = stringValue(payment.status);
  const updatedAt = stringValue(payment.updated_at) ?? event.created_at ?? null;
  const paymentMoney = payment.amount_money as
    | Record<string, unknown>
    | undefined;
  const paymentAmount = integerValue(paymentMoney?.amount);
  const paymentCurrency = stringValue(paymentMoney?.currency);
  const paymentLocationId = stringValue(payment.location_id);
  const riskEvaluation = payment.risk_evaluation as
    | Record<string, unknown>
    | undefined;
  const riskLevel = stringValue(riskEvaluation?.risk_level) ?? "UNKNOWN";
  if (paymentStatus === "COMPLETED" && !Array.isArray(payment.processing_fee)) {
    throw new Error("Completed payment is missing processing fee data.");
  }
  const processingFees = Array.isArray(payment.processing_fee)
    ? payment.processing_fee
    : [];
  const processingFeeAmount = processingFees.reduce((total, fee) => {
    if (typeof fee !== "object" || fee === null) return total;
    const feeMoney = (fee as Record<string, unknown>).amount_money;
    if (typeof feeMoney !== "object" || feeMoney === null) return total;
    return total +
      (integerValue((feeMoney as Record<string, unknown>).amount) ?? 0);
  }, 0);
  const relatedReservationId = reservationId(payment.reference_id);
  if (
    !paymentId || !paymentStatus || !updatedAt || !relatedReservationId ||
    paymentAmount === null || !paymentCurrency || !paymentLocationId
  ) {
    throw new Error("Payment event is missing required fields.");
  }

  const { data: reconciled, error } = await supabase.rpc(
    "reconcile_square_payment",
    {
      requested_reservation_id: relatedReservationId,
      requested_payment_id: paymentId,
      requested_payment_status: paymentStatus,
      requested_amount_cents: paymentAmount,
      requested_currency: paymentCurrency,
      requested_location_id: paymentLocationId,
      expected_location_id: squareLocationId,
      requested_risk_level: riskLevel,
      requested_processing_fee_cents: processingFeeAmount,
      requested_receipt_url: stringValue(payment.receipt_url),
      requested_updated_at: updatedAt,
    },
  );

  if (error) throw error;
  if (!reconciled) {
    throw new Error("Payment event did not match a reservation.");
  }
  return {
    reservationId: relatedReservationId,
    paymentStatus,
  };
}

async function reconcileRefund(event: SquareEvent) {
  const refund = event.data?.object?.refund;
  if (!refund) throw new Error("Refund event has no refund object.");

  const refundId = stringValue(refund.id);
  const paymentId = stringValue(refund.payment_id);
  const refundStatus = stringValue(refund.status);
  const updatedAt = stringValue(refund.updated_at) ?? event.created_at ?? null;
  const refundMoney = refund.amount_money as
    | Record<string, unknown>
    | undefined;
  const refundAmount = integerValue(refundMoney?.amount);
  if (
    !refundId || !paymentId || !refundStatus || !updatedAt ||
    refundAmount === null
  ) {
    throw new Error("Refund event is missing required fields.");
  }

  const { data: reconciled, error } = await supabase.rpc(
    "reconcile_square_refund",
    {
      requested_payment_id: paymentId,
      requested_refund_id: refundId,
      requested_refund_status: refundStatus,
      requested_refund_amount: refundAmount,
      requested_updated_at: updatedAt,
    },
  );

  if (error) throw error;
  if (!reconciled) throw new Error("Refund event did not match a reservation.");
  return reconciled;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }
  if (
    !supabaseUrl || !serviceRoleKey || !signatureKey || !squareLocationId ||
    !notificationUrl || !["sandbox", "production"].includes(squareEnvironment)
  ) {
    return jsonResponse({ error: "Webhook is not configured." }, 503);
  }

  const rawBody = await request.text();
  const suppliedSignature =
    request.headers.get("x-square-hmacsha256-signature") ?? "";
  if (
    !suppliedSignature || !await verifySignature(rawBody, suppliedSignature)
  ) {
    return jsonResponse({ error: "Invalid signature." }, 403);
  }

  let event: SquareEvent;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "Invalid JSON." }, 400);
  }

  const eventId = stringValue(event.event_id);
  const eventType = stringValue(event.type);
  const objectId = stringValue(event.data?.id);
  const eventCreatedAt = stringValue(event.created_at);
  if (!eventId || !eventType || !eventCreatedAt) {
    return jsonResponse({ error: "Invalid event." }, 400);
  }

  const supportedEvents = new Set([
    "payment.created",
    "payment.updated",
    "refund.created",
    "refund.updated",
  ]);
  if (!supportedEvents.has(eventType)) {
    return jsonResponse({ received: true, ignored: true }, 200);
  }

  const claimToken = crypto.randomUUID();
  const { data: claimStatus, error: claimError } = await supabase.rpc(
    "claim_square_webhook_event",
    {
      requested_event_id: eventId,
      requested_event_type: eventType,
      requested_object_id: objectId,
      requested_event_created_at: eventCreatedAt,
      requested_claim_token: claimToken,
    },
  );
  if (claimError) {
    return jsonResponse({ error: "Event could not be claimed." }, 500);
  }
  if (claimStatus === "completed") {
    return jsonResponse({ received: true, duplicate: true }, 200);
  }
  if (claimStatus === "stale") {
    return jsonResponse({ error: "Event timestamp is invalid." }, 401);
  }
  if (claimStatus !== "claimed") {
    return jsonResponse({ error: "Event is already processing." }, 503);
  }

  try {
    if (eventType.startsWith("payment.")) {
      await reconcilePayment(event);
    } else {
      await reconcileRefund(event);
    }

    try {
      await processRelinquishRefunds();
      await processWaitlistClaims();
    } catch (refundError) {
      // The swap is already committed; the reconcile worker retries refunds.
      console.error("Relinquish refund processing failed", {
        eventId,
        message: refundError instanceof Error
          ? refundError.message
          : "Unknown error",
      });
    }

    try {
      await processReservationEmailOutbox(supabase, {
        resendApiKey,
        resendFromEmail,
        siteUrl,
        reservationManagementEnabled,
        managementTokenSecret,
      }, 5);
    } catch (emailError) {
      console.error("Reservation email outbox processing failed", {
        eventId,
        message: emailError instanceof Error
          ? emailError.message
          : "Unknown error",
      });
    }

    const { data: completed, error: completionError } = await supabase.rpc(
      "complete_square_webhook_event",
      {
        requested_event_id: eventId,
        requested_claim_token: claimToken,
      },
    );
    if (completionError) throw completionError;
    if (!completed) throw new Error("Webhook event claim ownership was lost.");

    return jsonResponse({ received: true }, 200);
  } catch (error) {
    await supabase.rpc(
      "release_square_webhook_event",
      {
        requested_event_id: eventId,
        requested_claim_token: claimToken,
      },
    );
    console.error("Square webhook reconciliation failed", {
      eventId,
      eventType,
      message: error instanceof Error ? error.message : "Unknown error",
    });
    return jsonResponse({ error: "Webhook processing failed." }, 500);
  }
});
