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

export function leaveWaitlistUrl(token: string) {
  return `${supabaseUrl}/functions/v1/leave-waitlist?token=${encodeURIComponent(token)}`;
}

export function unsubscribeUrl(token: string) {
  return `${supabaseUrl}/functions/v1/unsubscribe-upick-alerts?token=${
    encodeURIComponent(token)
  }`;
}

export function unsubscribeLanding(status: "success" | "invalid") {
  return `${siteUrl}/waitlist-unsubscribed.html?status=${status}`;
}

const FONT = "Arial, Helvetica, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";

// Branded shell shared by every waitlist email. bodyHtml is trusted markup;
// callers must escape any user-provided text before passing it in.
export function brandedEmail(options: {
  preheader: string;
  eyebrow: string;
  headline: string;
  bodyHtml: string;
  button?: { label: string; url: string };
  unsubscribe?: string;
}) {
  const button = options.button
    ? `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 8px 0 26px;"><tr><td style="background-color: #1d261f; border-radius: 4px;"><a href="${
      escapeHtml(options.button.url)
    }" style="display: inline-block; padding: 15px 30px; color: #ffffff; font-family: ${FONT}; font-size: 13px; font-weight: 700; letter-spacing: 2px; line-height: 18px; text-decoration: none; text-transform: uppercase;">${
      escapeHtml(options.button.label)
    }</a></td></tr></table>`
    : "";
  const unsubscribe = options.unsubscribe
    ? ` <a href="${
      escapeHtml(options.unsubscribe)
    }" style="color: #687b6e;">Unsubscribe</a>`
    : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(options.headline)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f3efe8;">
  <div style="display: none; max-height: 0; overflow: hidden; opacity: 0; color: transparent;">${
    escapeHtml(options.preheader)
  }</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; background-color: #f3efe8;">
    <tr>
      <td align="center" style="padding: 28px 12px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width: 100%; max-width: 600px; border-collapse: separate; border-spacing: 0; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 8px 26px rgba(29, 38, 31, 0.10);">
          <tr>
            <td align="center" style="padding: 30px 28px 26px; background-color: #1d261f; border-bottom: 5px solid #e3a044;">
              <img src="https://thebarrensmaine.com/images/barrens-logo.png" width="180" alt="The Barrens" style="display: block; width: 180px; max-width: 100%; height: auto; margin: 0 auto; border: 0; color: #ffffff; font-family: ${SERIF}; font-size: 24px; font-weight: 700;">
              <div style="padding-top: 12px; color: #f3efe8; font-family: ${FONT}; font-size: 11px; font-weight: 700; letter-spacing: 2px; line-height: 16px; text-transform: uppercase;">Wild Maine blueberries &bull; Stockton Springs</div>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 42px 12px;">
              <div style="margin: 0 0 10px; color: #228b49; font-family: ${FONT}; font-size: 12px; font-weight: 700; letter-spacing: 1.7px; line-height: 18px; text-transform: uppercase;">${
    escapeHtml(options.eyebrow)
  }</div>
              <h1 style="margin: 0 0 18px; color: #1d261f; font-family: ${SERIF}; font-size: 34px; font-weight: 400; line-height: 40px;">${
    escapeHtml(options.headline)
  }</h1>
              <div style="color: #46584b; font-family: ${FONT}; font-size: 16px; line-height: 26px;">${options.bodyHtml}</div>
              ${button}
            </td>
          </tr>
          <tr>
            <td style="padding: 22px 42px 32px; border-top: 1px solid #d9d0bf; color: #687b6e; font-family: ${FONT}; font-size: 12px; line-height: 19px;">The Barrens &middot; 6 Blueberry Lane, Stockton Springs, Maine. Questions? Email <a href="mailto:hello@thebarrensmaine.com" style="color: #687b6e;">hello@thebarrensmaine.com</a>.${unsubscribe}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export const paragraph = (html: string) =>
  `<p style="margin: 0 0 18px;">${html}</p>`;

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
    html: brandedEmail({
      preheader: `You're on the list for the ${label}.`,
      eyebrow: "Waitlist",
      headline: "You're on the list.",
      bodyHtml: paragraph(
        `We'll email you when a <strong>${escapeHtml(label)}</strong> opens for <strong>${
          escapeHtml(when)
        }</strong>.`,
      ) +
        paragraph(
          "Alerts are first-come, first-served and do not hold a spot.",
        ),
      unsubscribe,
    }),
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
  return {
    to: email,
    subject: `${label} availability at The Barrens`,
    text:
      `${headline}${noteText}\n\nSpots are first-come, first-served and are not held for waitlist members. Reserve here: ${link}\n\nUnsubscribe: ${unsubscribe}\n\nThe Barrens`,
    html: brandedEmail({
      preheader: headline,
      eyebrow: "Spot available",
      headline,
      bodyHtml: (note ? paragraph(escapeHtml(note)) : "") +
        paragraph(
          "Spots are first-come, first-served and are not held for waitlist members.",
        ),
      button: { label: `Reserve your ${label}`, url: link },
      unsubscribe,
    }),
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
  leaveToken?: string,
): AlertEmail {
  const label = passTypeLabel(passType);
  const lines = entries.map((entry) =>
    `${formatAlertDate(entry.date)}, ${entry.waveLabel}: #${entry.position} in line (${entry.total} waiting)`
  );
  const intro = `Hi ${name}, you're in the queue for the ${label}. Here is your place in line for each date and time you chose:`;
  const outro =
    "When a spot opens, the first person in line is emailed first and has 24 hours to book it. If they pass or the time runs out, it moves to the next person. We'll email you when it's your turn. You can leave the queue any time with the unsubscribe link below.";
  return {
    to: email,
    subject: `Your place in line: ${label} at The Barrens`,
    text: `${intro}\n\n${lines.join("\n")}\n\n${outro}${
      leaveToken ? `\nLeave the queue: ${leaveWaitlistUrl(leaveToken)}` : ""
    }\n\nThe Barrens`,
    html: brandedEmail({
      preheader: `Your place in line for the ${label}.`,
      eyebrow: "Your place in line",
      headline: `You're in the queue, ${name}.`,
      bodyHtml: paragraph(escapeHtml(intro)) +
        `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; margin: 0 0 20px; border: 1px solid #d9d0bf; border-radius: 8px; background-color: #fbfaf6;">${
          entries.map((entry) =>
            `<tr><td style="padding: 14px 18px; border-bottom: 1px solid #e5dcc7; color: #1d261f; font-size: 15px; font-weight: 700; line-height: 22px;">${
              escapeHtml(formatAlertDate(entry.date))
            }<br><span style="color: #687b6e; font-weight: 400;">${
              escapeHtml(entry.waveLabel)
            }</span></td><td align="right" style="padding: 14px 18px; border-bottom: 1px solid #e5dcc7; color: #228b49; font-size: 20px; font-weight: 700; white-space: nowrap;">#${entry.position}<br><span style="color: #687b6e; font-size: 12px; font-weight: 400;">of ${entry.total} waiting</span></td></tr>`
          ).join("")
        }</table>` + paragraph(escapeHtml(outro)),
      unsubscribe: leaveToken ? leaveWaitlistUrl(leaveToken) : undefined,
    }),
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
