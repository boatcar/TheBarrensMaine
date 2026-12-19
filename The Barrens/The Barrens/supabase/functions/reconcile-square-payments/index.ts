import { createClient } from "npm:@supabase/supabase-js@2.49.1";

const SQUARE_API_VERSION = "2026-09-16";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const squareAccessToken = (Deno.env.get("SQUARE_ACCESS_TOKEN") ?? "").trim();
const squareLocationId = (Deno.env.get("SQUARE_LOCATION_ID") ?? "").trim();
const reconciliationSecret = (Deno.env.get("RECONCILIATION_SECRET") ?? "")
  .trim();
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
    const [{ data: snapshot, error: snapshotError }, payments] = await Promise
      .all([
        supabase.rpc("get_reconciliation_snapshot"),
        listRecentPayments(),
      ]);
    if (snapshotError) throw snapshotError;

    let reconciledCount = 0;
    for (const payment of payments) {
      if (await reconcilePayment(payment)) reconciledCount += 1;
    }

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
        reservations_scanned: reservations.length,
      },
    });

    return jsonResponse({
      status: "completed",
      discrepancies,
      payments_scanned: payments.length,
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
