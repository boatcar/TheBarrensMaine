import { createClient, type User } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";

const ALLOWED_METHODS = "GET, POST, OPTIONS";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY_BYTES = 8_192;
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "")
  .trim();
const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const resendFromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
const adminUserIds = new Set(
  (Deno.env.get("ADMIN_USER_IDS") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
);
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

type RescheduledReservation = {
  id: string;
  slot_id: string;
  starts_at: string;
  wave_starts_at: string;
  customer_name: string;
  customer_email: string;
  tier_type: "standard" | "private_standard" | "private_presale";
  vehicle_type: "car" | "suv" | "minivan" | "unspecified";
  adult_count: number;
  child_count: number;
  status: string;
  payment_status: string;
};

type AdminAuthResult =
  | { ok: true; user: User }
  | { ok: false; error: string; status: 401 | 403 };

type WaitlistRow = {
  id: string;
  created_at: string;
  name: string;
  email: string;
  pass_type: "standard" | "private";
  target_date: string;
  wave_time: string;
  notified_at: string | null;
};

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return sharedJsonResponse(body, status, origin, ALLOWED_METHODS);
}

function routeName(request: Request) {
  const segments = new URL(request.url).pathname.split("/").filter(Boolean);
  const functionIndex = segments.lastIndexOf("admin");
  return functionIndex >= 0 ? segments[functionIndex + 1] ?? "" : "";
}

function validDate(value: string) {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function addContactPostalCodes(
  dayView: unknown,
  rows: Array<{ reservation_id: string; contact_postal_code: string | null }>,
) {
  if (!isRecord(dayView) || !Array.isArray(dayView.waves)) return dayView;
  const postalCodes = new Map(
    rows.map((row) => [row.reservation_id, row.contact_postal_code]),
  );
  for (const wave of dayView.waves) {
    if (!isRecord(wave) || !Array.isArray(wave.slots)) continue;
    for (const slot of wave.slots) {
      if (!isRecord(slot) || !Array.isArray(slot.reservations)) continue;
      for (const reservation of slot.reservations) {
        if (!isRecord(reservation) || typeof reservation.id !== "string") {
          continue;
        }
        reservation.contact_postal_code =
          postalCodes.get(reservation.id) ?? null;
      }
    }
  }
  return dayView;
}

function addCheckInStates(
  dayView: unknown,
  rows: Array<{ reservation_id: string; checked_in_at: string | null }>,
) {
  if (!isRecord(dayView) || !Array.isArray(dayView.waves)) return dayView;
  const checkInStates = new Map(
    rows.map((row) => [row.reservation_id, row.checked_in_at]),
  );
  for (const wave of dayView.waves) {
    if (!isRecord(wave) || !Array.isArray(wave.slots)) continue;
    for (const slot of wave.slots) {
      if (!isRecord(slot) || !Array.isArray(slot.reservations)) continue;
      for (const reservation of slot.reservations) {
        if (!isRecord(reservation) || typeof reservation.id !== "string") {
          continue;
        }
        reservation.checked_in_at =
          checkInStates.get(reservation.id) ?? null;
      }
    }
  }
  return dayView;
}

function csvCell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function bearerToken(request: Request) {
  const authorization = request.headers.get("Authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? "";
}

function hasAdminRole(user: User) {
  const role = user.app_metadata?.role;
  const roles = user.app_metadata?.roles;
  return role === "admin" ||
    (Array.isArray(roles) && roles.includes("admin")) ||
    adminUserIds.has(user.id.toLowerCase());
}

async function authenticateAdmin(request: Request): Promise<AdminAuthResult> {
  const token = bearerToken(request);
  if (!token) {
    return { ok: false, error: "Authentication required.", status: 401 };
  }
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data.user) {
    return { ok: false, error: "Authentication required.", status: 401 };
  }
  if (!hasAdminRole(data.user)) {
    return { ok: false, error: "Admin access required.", status: 403 };
  }
  return { ok: true, user: data.user };
}

async function readJsonBody(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) return null;
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;",
      })[character] ?? character,
  );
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

async function recordNotification(
  reservationId: string,
  actorId: string,
  status: "delivered" | "failed",
  messageId: string | null,
  errorMessage: string | null,
) {
  const { error } = await supabase.rpc("record_reschedule_notification", {
    requested_reservation_id: reservationId,
    requested_actor_id: actorId,
    requested_status: status,
    requested_message_id: messageId,
    requested_error: errorMessage,
  });
  if (error) {
    console.error("Could not audit reschedule notification", {
      code: error.code,
      reservationId,
    });
  }
}

async function sendRescheduleEmail(
  reservation: RescheduledReservation,
  idempotencyKey: string,
) {
  if (!resendApiKey || !resendFromEmail) {
    return {
      ok: false as const,
      error: "Resend is not configured.",
    };
  }
  const start = formatMaineDateTime(reservation.starts_at);
  const end = formatMaineDateTime(
    new Date(
      new Date(reservation.starts_at).getTime() + 2 * 60 * 60 * 1000,
    ).toISOString(),
  );
  const guestName = escapeHtml(reservation.customer_name);
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({
      from: resendFromEmail,
      to: [reservation.customer_email],
      subject: "Your updated arrival time at The Barrens",
      text:
        `Hello ${reservation.customer_name},\n\nYour U-Pick reservation has been moved due to weather.\n\nNew arrival: ${start}\nPicking window ends: ${end}\n\nYour payment and reservation confirmation remain unchanged.\n\nThe Barrens`,
      html:
        `<p>Hello ${guestName},</p><p>Your U-Pick reservation has been moved due to weather.</p><p><strong>New arrival:</strong> ${
          escapeHtml(start)
        }<br><strong>Picking window ends:</strong> ${
          escapeHtml(end)
        }</p><p>Your payment and reservation confirmation remain unchanged.</p><p>The Barrens</p>`,
    }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.id !== "string") {
    return {
      ok: false as const,
      error: `Resend returned HTTP ${response.status}.`,
    };
  }
  return { ok: true as const, messageId: payload.id as string };
}

function rpcErrorResponse(
  message: string,
  origin: string | null,
) {
  const conflict = [
    "SLOT_UNAVAILABLE",
    "SAME_SLOT",
    "RESERVATION_NOT_CONFIRMED",
  ].some((code) => message.includes(code));
  const notFound = message.includes("RESERVATION_NOT_FOUND");
  return jsonResponse(
    {
      error: message.includes("SAME_SLOT")
        ? "Choose a different arrival slot."
        : message.includes("RESERVATION_NOT_CONFIRMED")
        ? "Only confirmed reservations can be moved."
        : message.includes("SLOT_UNAVAILABLE")
        ? "That arrival slot is no longer available."
        : notFound
        ? "Reservation not found."
        : "The admin request could not be completed.",
    },
    notFound ? 404 : conflict ? 409 : 500,
    origin,
  );
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: sharedCorsHeaders(origin, ALLOWED_METHODS),
    });
  }
  if (!isOriginConfigured() || !isAllowedOrigin(origin)) {
    return jsonResponse({ error: "Origin not allowed." }, 403, origin);
  }
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ error: "Admin API is not configured." }, 503, origin);
  }

  const auth = await authenticateAdmin(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status, origin);
  }

  const route = routeName(request);
  const url = new URL(request.url);

  if (request.method === "GET" && route === "day-view") {
    const date = url.searchParams.get("date") ?? "";
    if (!validDate(date)) {
      return jsonResponse({ error: "Date must use YYYY-MM-DD." }, 400, origin);
    }
    const [dayViewResult, postalCodeResult, checkInResult] = await Promise.all([
      supabase.rpc("get_admin_day_view", { requested_date: date }),
      supabase.rpc("get_admin_contact_postal_codes", {
        requested_date: date,
      }),
      supabase.rpc("get_admin_check_in_states", {
        requested_date: date,
      }),
    ]);
    if (dayViewResult.error || postalCodeResult.error || checkInResult.error) {
      const error = dayViewResult.error ?? postalCodeResult.error ??
        checkInResult.error;
      console.error("Admin day view failed", { code: error?.code });
      return rpcErrorResponse(error?.message ?? "", origin);
    }
    return jsonResponse(
      addCheckInStates(
        addContactPostalCodes(
          dayViewResult.data,
          postalCodeResult.data ?? [],
        ),
        checkInResult.data ?? [],
      ),
      200,
      origin,
    );
  }

  if (request.method === "GET" && route === "travel-report.csv") {
    const { data, error } = await supabase.rpc("get_admin_travel_zip_report");
    if (error) {
      console.error("Admin travel ZIP report failed", { code: error.code });
      return rpcErrorResponse(error.message, origin);
    }
    const columns = [
      "reservation_date",
      "home_zip",
      "experience",
      "tier_type",
      "adults",
      "children",
      "total_guests",
      "vehicle_type",
    ];
    const lines = [columns.map(csvCell).join(",")];
    for (const row of data ?? []) {
      lines.push([
        row.reservation_date,
        row.contact_postal_code,
        row.experience,
        row.tier_type,
        row.adult_count,
        row.child_count,
        row.total_guests,
        row.vehicle_type,
      ].map(csvCell).join(","));
    }
    const headers = new Headers(sharedCorsHeaders(origin, ALLOWED_METHODS));
    headers.set("Content-Type", "text/csv; charset=utf-8");
    headers.set(
      "Content-Disposition",
      'attachment; filename="the-barrens-travel-zip-report.csv"',
    );
    return new Response(`${lines.join("\r\n")}\r\n`, {
      status: 200,
      headers,
    });
  }

  if (request.method === "GET" && route === "waitlist") {
    const { data, error } = await supabase
      .from("waitlist")
      .select(
        "id,created_at,name,email,pass_type,target_date,wave_time,notified_at",
      )
      .order("target_date", { ascending: true })
      .order("wave_time", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(5000)
      .returns<WaitlistRow[]>();
    if (error) {
      console.error("Admin waitlist query failed", { code: error.code });
      return jsonResponse(
        { error: "Waitlist signups could not be loaded." },
        500,
        origin,
      );
    }
    return jsonResponse({ signups: data ?? [] }, 200, origin);
  }

  if (request.method === "GET" && route === "waitlist.csv") {
    const { data, error } = await supabase
      .from("waitlist")
      .select(
        "created_at,name,email,pass_type,target_date,wave_time,notified_at",
      )
      .order("target_date", { ascending: true })
      .order("wave_time", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(5000)
      .returns<Omit<WaitlistRow, "id">[]>();
    if (error) {
      console.error("Admin waitlist CSV query failed", { code: error.code });
      return jsonResponse(
        { error: "Waitlist export could not be prepared." },
        500,
        origin,
      );
    }
    const columns = [
      "target_date",
      "wave_time",
      "pass_type",
      "name",
      "email",
      "created_at",
      "notified_at",
    ];
    const lines = [columns.map(csvCell).join(",")];
    for (const row of data ?? []) {
      lines.push([
        row.target_date,
        row.wave_time,
        row.pass_type,
        row.name,
        row.email,
        row.created_at,
        row.notified_at,
      ].map(csvCell).join(","));
    }
    const headers = new Headers(sharedCorsHeaders(origin, ALLOWED_METHODS));
    headers.set("Content-Type", "text/csv; charset=utf-8");
    headers.set(
      "Content-Disposition",
      'attachment; filename="the-barrens-waitlist.csv"',
    );
    return new Response(`${lines.join("\r\n")}\r\n`, {
      status: 200,
      headers,
    });
  }

  if (request.method === "GET" && route === "open-slots") {
    const reservationId = url.searchParams.get("reservation_id") ?? "";
    if (!UUID_PATTERN.test(reservationId)) {
      return jsonResponse({ error: "Reservation ID is invalid." }, 400, origin);
    }
    const { data, error } = await supabase.rpc(
      "get_admin_reschedule_slots",
      { requested_reservation_id: reservationId },
    );
    if (error) return rpcErrorResponse(error.message, origin);
    return jsonResponse({ slots: data ?? [] }, 200, origin);
  }

  if (request.method === "POST" && route === "check-in") {
    const body = await readJsonBody(request);
    if (!isRecord(body)) {
      return jsonResponse({ error: "Request body is invalid." }, 400, origin);
    }
    const reservationId = typeof body.reservation_id === "string"
      ? body.reservation_id
      : "";
    if (
      !UUID_PATTERN.test(reservationId) ||
      typeof body.checked_in !== "boolean"
    ) {
      return jsonResponse(
        { error: "Check-in request is invalid." },
        400,
        origin,
      );
    }

    const { data, error } = await supabase.rpc("set_reservation_check_in", {
      requested_reservation_id: reservationId,
      requested_checked_in: body.checked_in,
      requested_actor_id: auth.user.id,
    });
    if (error) {
      if (error.message.includes("RESERVATION_NOT_CHECK_IN_ELIGIBLE")) {
        return jsonResponse(
          { error: "Only confirmed paid reservations can be checked in." },
          409,
          origin,
        );
      }
      return rpcErrorResponse(error.message, origin);
    }
    return jsonResponse(data, 200, origin);
  }

  if (request.method === "POST" && route === "reschedule") {
    const body = await readJsonBody(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ error: "Request body is invalid." }, 400, origin);
    }
    const input = body as Record<string, unknown>;
    const reservationId = typeof input.reservation_id === "string"
      ? input.reservation_id
      : "";
    const newSlotId = typeof input.new_slot_id === "string"
      ? input.new_slot_id
      : "";
    const reason = typeof input.reason === "string"
      ? input.reason.trim()
      : "weather_reschedule";
    if (
      !UUID_PATTERN.test(reservationId) ||
      !UUID_PATTERN.test(newSlotId) ||
      reason.length < 1 ||
      reason.length > 200
    ) {
      return jsonResponse(
        { error: "Reschedule request is invalid." },
        400,
        origin,
      );
    }

    const { data, error } = await supabase.rpc("reschedule_reservation", {
      requested_reservation_id: reservationId,
      requested_new_slot_id: newSlotId,
      requested_actor_id: auth.user.id,
      requested_reason: reason,
    }).single<RescheduledReservation>();
    if (error || !data) {
      return rpcErrorResponse(error?.message ?? "", origin);
    }

    const requestId = request.headers.get("X-Request-ID")?.trim() ||
      crypto.randomUUID();
    const email = await sendRescheduleEmail(
      data,
      `reschedule/${reservationId}/${newSlotId}/${requestId}`,
    );
    if (!email.ok) {
      await recordNotification(
        reservationId,
        auth.user.id,
        "failed",
        null,
        email.error,
      );
      return jsonResponse(
        {
          reservation: data,
          notification: {
            status: "failed",
            error: "Reservation moved, but the email could not be sent.",
          },
        },
        502,
        origin,
      );
    }

    await recordNotification(
      reservationId,
      auth.user.id,
      "delivered",
      email.messageId,
      null,
    );
    return jsonResponse(
      {
        reservation: data,
        notification: { status: "delivered" },
      },
      200,
      origin,
    );
  }

  return jsonResponse({ error: "Route not found." }, 404, origin);
});
