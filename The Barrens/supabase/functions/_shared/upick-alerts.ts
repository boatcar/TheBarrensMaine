import type { SupabaseClient, User } from "npm:@supabase/supabase-js@2.49.1";

export type AlertPassType = "standard" | "private";

export const siteUrl = (Deno.env.get("SITE_URL") ?? "").trim().replace(
  /\/+$/,
  "",
);
const resendApiKey = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const resendFromEmail = (Deno.env.get("RESEND_FROM_EMAIL") ?? "").trim();
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const adminUserIds = new Set(
  (Deno.env.get("ADMIN_USER_IDS") ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean),
);

export type AlertEmail = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

export function resendConfigured() {
  return Boolean(resendApiKey && resendFromEmail);
}

export function escapeHtml(value: string) {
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

export function passTypeLabel(passType: AlertPassType) {
  return passType === "private"
    ? "Private Barrens Pass"
    : "Barrens Field Pass";
}

export function formatAlertDate(isoDate: string | null) {
  if (!isoDate) return "any available date";
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

export function bookingUrl(passType: AlertPassType) {
  return `${siteUrl}/reservations.html?experience=${passType}`;
}

export function unsubscribeUrl(token: string) {
  return `${supabaseUrl}/functions/v1/unsubscribe-upick-alerts?token=${
    encodeURIComponent(token)
  }`;
}

export function unsubscribeLanding(status: "success" | "invalid") {
  return `${siteUrl}/waitlist-unsubscribed.html?status=${status}`;
}

export function buildConfirmationEmail(
  email: string,
  passType: AlertPassType,
  preferredDate: string | null,
  token: string,
): AlertEmail {
  const label = passTypeLabel(passType);
  const when = formatAlertDate(preferredDate);
  const unsubscribe = unsubscribeUrl(token);
  return {
    to: email,
    subject: `You're on The Barrens waitlist: ${label}`,
    text:
      `You're on the list.\n\nWe'll email you when a ${label} opens for ${when}. Alerts are first-come, first-served and do not hold a spot.\n\nUnsubscribe: ${unsubscribe}\n\nThe Barrens`,
    html: `<p>You're on the list.</p><p>We'll email you when a <strong>${
      escapeHtml(label)
    }</strong> opens for <strong>${
      escapeHtml(when)
    }</strong>. Alerts are first-come, first-served and do not hold a spot.</p><p><a href="${
      escapeHtml(unsubscribe)
    }">Unsubscribe</a></p><p>The Barrens</p>`,
  };
}

export function buildAvailabilityEmail(
  email: string,
  passType: AlertPassType,
  openedDate: string | null,
  note: string,
  token: string,
): AlertEmail {
  const label = passTypeLabel(passType);
  const when = openedDate ? formatAlertDate(openedDate) : null;
  const link = bookingUrl(passType);
  const unsubscribe = unsubscribeUrl(token);
  const headline = when
    ? `A ${label} just opened for ${when}.`
    : `New ${label} availability just opened.`;
  const noteText = note ? `\n\n${note}` : "";
  const noteHtml = note ? `<p>${escapeHtml(note)}</p>` : "";
  return {
    to: email,
    subject: `${label} availability at The Barrens`,
    text:
      `${headline}${noteText}\n\nSpots are first-come, first-served and are not held for waitlist members. Reserve here: ${link}\n\nUnsubscribe: ${unsubscribe}\n\nThe Barrens`,
    html: `<p>${escapeHtml(headline)}</p>${noteHtml}<p>Spots are first-come, first-served and are not held for waitlist members.</p><p><a href="${
      escapeHtml(link)
    }">Reserve your ${
      escapeHtml(label)
    }</a></p><p><a href="${
      escapeHtml(unsubscribe)
    }">Unsubscribe</a></p><p>The Barrens</p>`,
  };
}

export type QueuePosition = {
  date: string;
  waveLabel: string;
  position: number;
  total: number;
};

export function buildQueueEmail(
  email: string,
  name: string,
  passType: AlertPassType,
  entries: QueuePosition[],
): AlertEmail {
  const label = passTypeLabel(passType);
  const lines = entries.map((entry) =>
    `${formatAlertDate(entry.date)}, ${entry.waveLabel}: #${entry.position} in line (${entry.total} waiting)`
  );
  const intro = `Hi ${name}, you're in the queue for the ${label}. Here is your place in line for each date and time you chose:`;
  const outro =
    "When a spot opens, the first person in line is emailed first and has 24 hours to book it. If they pass or the time runs out, it moves to the next person. We'll email you when it's your turn. To leave a queue, just reply to this email.";
  return {
    to: email,
    subject: `Your place in line: ${label} at The Barrens`,
    text: `${intro}\n\n${lines.join("\n")}\n\n${outro}\n\nThe Barrens`,
    html: `<p>${escapeHtml(intro)}</p><ul>${
      entries.map((entry) =>
        `<li><strong>${
          escapeHtml(formatAlertDate(entry.date))
        }, ${escapeHtml(entry.waveLabel)}</strong>: #${entry.position} in line (${entry.total} waiting)</li>`
      ).join("")
    }</ul><p>${escapeHtml(outro)}</p><p>The Barrens</p>`,
  };
}
function resendBody(message: AlertEmail) {
  return {
    from: resendFromEmail,
    to: [message.to],
    subject: message.subject,
    text: message.text,
    html: message.html,
  };
}

export async function sendEmail(message: AlertEmail, idempotencyKey: string) {
  if (!resendConfigured()) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(resendBody(message)),
  });
  return response.ok;
}

// Resend's batch endpoint accepts up to 100 messages per request.
export async function sendEmailBatch(
  messages: AlertEmail[],
  idempotencyKey: string,
) {
  if (!resendConfigured()) return false;
  const response = await fetch("https://api.resend.com/emails/batch", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(messages.map(resendBody)),
  });
  return response.ok;
}

export type AdminAuthResult =
  | { ok: true; user: User }
  | { ok: false; error: string; status: 401 | 403 };

function hasAdminRole(user: User) {
  const role = user.app_metadata?.role;
  const roles = user.app_metadata?.roles;
  return role === "admin" ||
    (Array.isArray(roles) && roles.includes("admin")) ||
    adminUserIds.has(user.id.toLowerCase());
}

// Same rules as the staff admin function: a valid Supabase session whose
// user has the admin role or is listed in ADMIN_USER_IDS.
export async function authenticateAdmin(
  request: Request,
  supabase: SupabaseClient,
): Promise<AdminAuthResult> {
  const match = (request.headers.get("Authorization") ?? "").match(
    /^Bearer\s+(.+)$/i,
  );
  const token = match?.[1]?.trim() ?? "";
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
