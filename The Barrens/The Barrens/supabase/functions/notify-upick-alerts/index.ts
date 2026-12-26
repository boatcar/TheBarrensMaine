import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";
import {
  MAX_PAYMENT_BODY_BYTES,
  validateUpickAlertNotifyPayload,
} from "../_shared/validation.ts";
import {
  type AlertEmail,
  authenticateAdmin,
  buildAvailabilityEmail,
  resendConfigured,
  sendEmailBatch,
  siteUrl,
} from "../_shared/upick-alerts.ts";

const ALLOWED_METHODS = "POST, OPTIONS";
const BATCH_SIZE = 100;
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

type AlertRow = {
  id: string;
  email: string;
  unsubscribe_token: string;
};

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
  if (!supabaseUrl || !serviceRoleKey || !siteUrl || !resendConfigured()) {
    return jsonResponse({ error: "Alerts are not configured." }, 503, origin);
  }

  const auth = await authenticateAdmin(request, supabase);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status, origin);
  }

  const validation = validateUpickAlertNotifyPayload(
    await readJsonBody(request),
  );
  if (!validation.ok) {
    return jsonResponse({ error: validation.error }, 400, origin);
  }
  const { pass_type: passType, opened_date: openedDate, note } =
    validation.value;

  let query = supabase
    .from("upick_alerts")
    .select("id, email, unsubscribe_token")
    .eq("status", "active")
    .eq("pass_type", passType)
    .order("created_at", { ascending: true });
  query = openedDate
    ? query.or(`preferred_date.is.null,preferred_date.eq.${openedDate}`)
    : query.is("preferred_date", null);
  const { data, error } = await query;
  if (error) {
    console.error("U Pick alerts lookup failed", { code: error.code });
    return jsonResponse(
      { error: "Could not load the alert list." },
      500,
      origin,
    );
  }

  // One email per address, even if it joined for several dates.
  const recipients = new Map<string, AlertRow>();
  const rowIdsByEmail = new Map<string, string[]>();
  for (const row of (data ?? []) as AlertRow[]) {
    if (!recipients.has(row.email)) recipients.set(row.email, row);
    rowIdsByEmail.set(row.email, [
      ...(rowIdsByEmail.get(row.email) ?? []),
      row.id,
    ]);
  }

  const batchId = crypto.randomUUID();
  const entries = Array.from(recipients.values());
  let sent = 0;
  let failed = 0;
  for (let offset = 0; offset < entries.length; offset += BATCH_SIZE) {
    const chunk = entries.slice(offset, offset + BATCH_SIZE);
    const messages: AlertEmail[] = chunk.map((row) =>
      buildAvailabilityEmail(
        row.email,
        passType,
        openedDate,
        note,
        row.unsubscribe_token,
      )
    );
    let delivered = false;
    try {
      delivered = await sendEmailBatch(
        messages,
        `upick-alerts-${batchId}-${offset}`,
      );
    } catch (sendError) {
      console.error("U Pick alerts batch failed", sendError);
    }
    if (!delivered) {
      failed += chunk.length;
      continue;
    }
    sent += chunk.length;
    const { error: stampError } = await supabase
      .from("upick_alerts")
      .update({ last_notified_at: new Date().toISOString() })
      .in("id", chunk.flatMap((row) => rowIdsByEmail.get(row.email) ?? []));
    if (stampError) {
      console.error("U Pick alerts could not stamp notifications", {
        code: stampError.code,
      });
    }
  }

  return jsonResponse(
    { success: failed === 0, recipients: entries.length, sent, failed },
    failed === 0 ? 200 : 502,
    origin,
  );
});
