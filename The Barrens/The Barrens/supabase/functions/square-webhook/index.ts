import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  buildReservationConfirmationEmail,
  type ReservationConfirmation,
} from "../_shared/reservation-confirmation.ts";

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

type ConfirmationEmailClaim = {
  status: "claimed" | "sent" | "processing" | "not_ready";
  message_id?: string | null;
  reservation?: ReservationConfirmation;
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

async function sendReservationConfirmation(reservationId: string) {
  if (!resendApiKey || !resendFromEmail) {
    throw new Error("Reservation confirmation email is not configured.");
  }

  const claimToken = crypto.randomUUID();
  const { data, error } = await supabase.rpc(
    "claim_reservation_confirmation_email",
    {
      requested_reservation_id: reservationId,
      requested_claim_token: claimToken,
    },
  );
  if (error) throw error;

  const claim = data as ConfirmationEmailClaim | null;
  if (claim?.status === "sent" || claim?.status === "processing") return;
  if (claim?.status !== "claimed" || !claim.reservation) {
    throw new Error("Reservation confirmation email is not ready.");
  }

  try {
    if (reservationManagementEnabled) {
      const manageToken = crypto.randomUUID().replaceAll("-", "") +
        crypto.randomUUID().replaceAll("-", "");
      const { data: tokenStored, error: tokenError } = await supabase.rpc(
        "set_reservation_manage_token",
        {
          requested_reservation_id: reservationId,
          requested_manage_token: manageToken,
        },
      );
      if (tokenError || !tokenStored || !siteUrl) {
        throw tokenError ??
          new Error("Reservation management link could not be created.");
      }
      claim.reservation.manage_url =
        `${siteUrl}/manage-reservation.html#token=${
          encodeURIComponent(manageToken)
        }`;
    }
    const email = buildReservationConfirmationEmail(claim.reservation);
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": `reservation-confirmation/${reservationId}`,
      },
      body: JSON.stringify({
        from: resendFromEmail,
        to: [claim.reservation.customer_email],
        subject: email.subject,
        text: email.text,
        html: email.html,
      }),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || typeof payload?.id !== "string") {
      throw new Error(`Resend returned HTTP ${response.status}.`);
    }

    const { data: completed, error: completionError } = await supabase.rpc(
      "complete_reservation_confirmation_email",
      {
        requested_reservation_id: reservationId,
        requested_claim_token: claimToken,
        requested_message_id: payload.id,
      },
    );
    if (completionError) throw completionError;
    if (!completed) {
      throw new Error("Reservation confirmation email claim was lost.");
    }
  } catch (error) {
    await supabase.rpc("release_reservation_confirmation_email", {
      requested_reservation_id: reservationId,
      requested_claim_token: claimToken,
    });
    throw error;
  }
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
  if (refundStatus !== "COMPLETED") return null;

  const { data: completion, error: completionError } = await supabase.rpc(
    "get_refund_completion",
    { requested_payment_id: paymentId },
  );
  if (completionError) throw completionError;
  return completion as {
    reservation_id: string;
    customer_name: string;
    customer_email: string;
    starts_at: string;
    total_cents: number;
    square_refund_id: string;
  } | null;
}

async function sendRefundConfirmation(completion: {
  reservation_id: string;
  customer_name: string;
  customer_email: string;
  starts_at: string;
  total_cents: number;
}) {
  if (!resendApiKey || !resendFromEmail) {
    throw new Error("Refund confirmation email is not configured.");
  }
  const amount = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(completion.total_cents / 100);
  const arrival = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(completion.starts_at));
  const emailResponse = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key":
        `reservation-refund-completed/${completion.reservation_id}`,
    },
    body: JSON.stringify({
      from: resendFromEmail,
      to: [completion.customer_email],
      subject: "Your refund from The Barrens is complete",
      text:
        `Hello ${completion.customer_name},\n\nSquare confirmed your full refund of ${amount} for the reservation that was scheduled for ${arrival}. The reservation is cancelled and the field time has been released.\n\nSorry to see you cancel. We hope to see ya next time!\n\nThe Barrens`,
      html:
        `<p>Hello ${
          completion.customer_name.replace(/[&<>"']/g, "")
        },</p><p>Square confirmed your full refund of <strong>${amount}</strong> for the reservation that was scheduled for <strong>${arrival}</strong>.</p><p>The reservation is cancelled and the field time has been released.</p><p>Sorry to see you cancel. We hope to see ya next time!</p><p>The Barrens</p>`,
    }),
  });
  const payload = await emailResponse.json().catch(() => null);
  if (!emailResponse.ok || typeof payload?.id !== "string") {
    throw new Error(`Resend returned HTTP ${emailResponse.status}.`);
  }
  await supabase.rpc("record_refund_notification", {
    requested_reservation_id: completion.reservation_id,
    requested_status: "delivered",
    requested_message_id: payload.id,
    requested_error: null,
  });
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
    return jsonResponse({ error: "Event is outside the replay window." }, 401);
  }
  if (claimStatus !== "claimed") {
    return jsonResponse({ error: "Event is already processing." }, 503);
  }

  try {
    if (eventType.startsWith("payment.")) {
      const payment = await reconcilePayment(event);
      if (payment.paymentStatus === "COMPLETED") {
        await sendReservationConfirmation(payment.reservationId);
      }
    } else {
      const completion = await reconcileRefund(event);
      if (completion) await sendRefundConfirmation(completion);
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
