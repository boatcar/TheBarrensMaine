import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { processReservationEmailOutbox } from "../_shared/reservation-email-outbox.ts";
import { processRelinquishRefunds, processWaitlistClaims } from "../_shared/manage-pass.ts";

const SQUARE_API_VERSION = "2026-09-16";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const squareAccessToken = (Deno.env.get("SQUARE_ACCESS_TOKEN") ?? "").trim();
const squareLocationId = (Deno.env.get("SQUARE_LOCATION_ID") ?? "").trim();
const reconciliationSecret = (Deno.env.get("RECONCILIATION_SECRET") ?? "")
  .trim();
const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const resendFromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
const siteUrl = (Deno.env.get("SITE_URL") ?? "").trim().replace(/\/+$/, "");
const reservationManagementEnabled =
  (Deno.env.get("RESERVATION_MANAGEMENT_ENABLED") ?? "").trim() === "true";
const managementTokenSecret =
  (Deno.env.get("RESERVATION_MANAGEMENT_TOKEN_SECRET") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "")
  .trim()
  .toLowerCase();
const squareBaseUrl = squareEnvironment === "sandbox"
  ? "https://connect.squareupsandbox.com"
  : "https://connect.squareup.com";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type SquarePayment = {
  id?: string;
  reference_id?: string;
  status?: string;
  updated_at?: string;
  receipt_url?: string;
  location_id?: string;
  amount_money?: { amount?: number; currency?: string };
  risk_evaluation?: { risk_level?: string };
  processing_fee?: Array<{ amount_money?: { amount?: number } }>;
};

type SquareRefund = {
  id?: string;
  payment_id?: string;
  status?: string;
  updated_at?: string;
  amount_money?: { amount?: number; currency?: string };
};

type PendingRefund = {
  reservation_id?: string;
  payment_id?: string;
  refund_id?: string;
};

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function listRecentPayments() {
  const payments: SquarePayment[] = [];
  const beginTime = new Date(Date.now() - 7 * 24 * 60 * 60 * 1_000)
    .toISOString();
  let cursor = "";
  do {
    const url = new URL(`${squareBaseUrl}/v2/payments`);
    url.searchParams.set("location_id", squareLocationId);
    url.searchParams.set("begin_time", beginTime);
    url.searchParams.set("sort_order", "ASC");
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, {
      headers: {
        "Authorization": `Bearer ${squareAccessToken}`,
        "Square-Version": SQUARE_API_VERSION,
      },
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(`Square list payments failed with ${response.status}`);
    }
    payments.push(...(Array.isArray(result.payments) ? result.payments : []));
    cursor = typeof result.cursor === "string" ? result.cursor : "";
  } while (cursor);
  return payments;
}

async function squareRequest(path: string) {
  const response = await fetch(`${squareBaseUrl}${path}`, {
    headers: {
      "Authorization": `Bearer ${squareAccessToken}`,
      "Square-Version": SQUARE_API_VERSION,
    },
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(`Square request failed with ${response.status}`);
  }
  return result;
}

async function listRecentRefunds() {
  const refunds: SquareRefund[] = [];
  const beginTime = new Date(Date.now() - 30 * 24 * 60 * 60 * 1_000)
    .toISOString();
  let cursor = "";
  do {
    const url = new URL(`${squareBaseUrl}/v2/refunds`);
    url.searchParams.set("location_id", squareLocationId);
    url.searchParams.set("begin_time", beginTime);
    url.searchParams.set("sort_order", "ASC");
    url.searchParams.set("limit", "100");
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await fetch(url, {
      headers: {
        "Authorization": `Bearer ${squareAccessToken}`,
        "Square-Version": SQUARE_API_VERSION,
      },
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(`Square list refunds failed with ${response.status}`);
    }
    refunds.push(...(Array.isArray(result.refunds) ? result.refunds : []));
    cursor = typeof result.cursor === "string" ? result.cursor : "";
  } while (cursor);
  return refunds;
}

async function getRefund(refundId: string) {
  const result = await squareRequest(
    `/v2/refunds/${encodeURIComponent(refundId)}`,
  );
  return result.refund as SquareRefund | undefined;
}

async function reconcilePayment(payment: SquarePayment) {
  if (
    !payment.id || !payment.reference_id ||
    !UUID_PATTERN.test(payment.reference_id) || !payment.status ||
    !payment.updated_at || !payment.location_id ||
    !Number.isSafeInteger(payment.amount_money?.amount) ||
    payment.amount_money?.currency !== "USD" ||
    (payment.status === "COMPLETED" && !Array.isArray(payment.processing_fee))
  ) {
    return false;
  }
  const processingFee = (payment.processing_fee ?? []).reduce(
    (total, fee) =>
      total +
      (Number.isSafeInteger(fee.amount_money?.amount)
        ? fee.amount_money!.amount!
        : 0),
    0,
  );
  const { data, error } = await supabase.rpc("reconcile_square_payment", {
    requested_reservation_id: payment.reference_id,
    requested_payment_id: payment.id,
    requested_payment_status: payment.status,
    requested_amount_cents: payment.amount_money.amount,
    requested_currency: payment.amount_money.currency,
    requested_location_id: payment.location_id,
    expected_location_id: squareLocationId,
    requested_risk_level: payment.risk_evaluation?.risk_level ?? "UNKNOWN",
    requested_processing_fee_cents: processingFee,
    requested_receipt_url: payment.receipt_url ?? null,
    requested_updated_at: payment.updated_at,
  });
  if (error) throw error;
  return data === true;
}

async function reconcileRefund(refund: SquareRefund) {
  if (
    !refund.id || !refund.payment_id || !refund.status || !refund.updated_at ||
    !Number.isSafeInteger(refund.amount_money?.amount) ||
    refund.amount_money?.currency !== "USD"
  ) {
    return false;
  }
  const { data, error } = await supabase.rpc("reconcile_square_refund", {
    requested_payment_id: refund.payment_id,
    requested_refund_id: refund.id,
    requested_refund_status: refund.status,
    requested_refund_amount: refund.amount_money.amount,
    requested_updated_at: refund.updated_at,
  });
  if (error) throw error;
  return data === true;
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }
  if (
    !supabaseUrl || !serviceRoleKey || !squareAccessToken ||
    !squareLocationId || !reconciliationSecret ||
    !["sandbox", "production"].includes(squareEnvironment)
  ) {
    return jsonResponse({ error: "Reconciliation is not configured." }, 503);
  }
  if (request.headers.get("x-reconciliation-secret") !== reconciliationSecret) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  const { data: runId, error: startError } = await supabase.rpc(
    "start_reconciliation_run",
  );
  if (startError || !runId) {
    return jsonResponse({ error: "Reconciliation could not start." }, 500);
  }

  try {
    const [
      { data: snapshot, error: snapshotError },
      { data: pendingRefundData, error: pendingRefundError },
      payments,
      recentRefunds,
    ] = await Promise.all([
        supabase.rpc("get_reconciliation_snapshot"),
        supabase.rpc("get_pending_square_refunds"),
        listRecentPayments(),
        listRecentRefunds(),
      ]);
    if (snapshotError) throw snapshotError;
    if (pendingRefundError) throw pendingRefundError;

    let reconciledCount = 0;
    for (const payment of payments) {
      if (await reconcilePayment(payment)) reconciledCount += 1;
    }

    const refundById = new Map(
      recentRefunds
        .filter((refund) => refund.id)
        .map((refund) => [refund.id!, refund]),
    );
    const pendingRefunds = Array.isArray(pendingRefundData)
      ? pendingRefundData as PendingRefund[]
      : [];
    for (const pending of pendingRefunds) {
      if (
        pending.refund_id &&
        !refundById.has(pending.refund_id)
      ) {
        const refund = await getRefund(pending.refund_id);
        if (refund?.id) refundById.set(refund.id, refund);
      }
    }

    let refundsReconciled = 0;
    for (const refund of refundById.values()) {
      if (await reconcileRefund(refund)) refundsReconciled += 1;
    }

    const relinquishResult = await processRelinquishRefunds().catch((error) => {
      console.error("Relinquish refund processing failed", error);
      return { refunded: 0, failed: 0 };
    });

    await processWaitlistClaims();

    const emailResult = await processReservationEmailOutbox(supabase, {
      resendApiKey,
      resendFromEmail,
      siteUrl,
      reservationManagementEnabled,
      managementTokenSecret,
    });

    const paymentByReservation = new Map(
      payments
        .filter((payment) => payment.reference_id)
        .map((payment) => [payment.reference_id, payment]),
    );
    const reservations = Array.isArray(snapshot) ? snapshot : [];
    const discrepancies = reservations.filter((reservation) => {
      const payment = paymentByReservation.get(reservation.reservation_id);
      if (!payment) return reservation.status === "confirmed";
      return (payment.status === "COMPLETED") !==
        (reservation.status === "confirmed");
    }).length;

    await supabase.rpc("complete_reconciliation_run", {
      requested_run_id: runId,
      requested_status: "completed",
      requested_discrepancies: discrepancies,
      requested_details: {
        payments_scanned: payments.length,
        payments_reconciled: reconciledCount,
        refunds_scanned: refundById.size,
        refunds_reconciled: refundsReconciled,
        relinquish_refunds: relinquishResult.refunded,
        relinquish_refund_failures: relinquishResult.failed,
        emails_sent: emailResult.sent,
        email_failures: emailResult.failed,
        reservations_scanned: reservations.length,
      },
    });

    return jsonResponse({
      status: "completed",
      discrepancies,
      payments_scanned: payments.length,
      refunds_scanned: refundById.size,
      emails_sent: emailResult.sent,
      email_failures: emailResult.failed,
    }, 200);
  } catch (error) {
    console.error("Daily Square reconciliation failed", error);
    await supabase.rpc("complete_reconciliation_run", {
      requested_run_id: runId,
      requested_status: "failed",
      requested_discrepancies: 0,
      requested_details: {
        error: error instanceof Error ? error.message : "Unknown error",
      },
    });
    return jsonResponse({ error: "Reconciliation failed." }, 500);
  }
});
