import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  buildReservationConfirmationEmail,
  type ReservationConfirmation,
} from "./reservation-confirmation.ts";

type EmailType = "confirmation" | "refund_completed";

type EmailClaim = {
  status: "claimed" | "empty";
  outbox_id?: string;
  email_type?: EmailType;
  reservation?: ReservationConfirmation;
};

type EmailConfig = {
  resendApiKey: string;
  resendFromEmail: string;
  siteUrl: string;
  reservationManagementEnabled: boolean;
  managementTokenSecret: string;
};

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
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
  }).format(new Date(value));
}

async function managementToken(secret: string, reservationId: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`reservation-management:${reservationId}`),
    ),
  );
  return btoa(String.fromCharCode(...signature))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function sendEmail(
  claim: EmailClaim,
  config: EmailConfig,
  supabase: SupabaseClient,
) {
  const reservation = claim.reservation;
  if (!claim.outbox_id || !claim.email_type || !reservation) {
    throw new Error("Email outbox claim is incomplete.");
  }

  let subject: string;
  let text: string;
  let html: string;
  if (claim.email_type === "confirmation") {
    if (config.reservationManagementEnabled) {
      if (!config.siteUrl || !config.managementTokenSecret) {
        throw new Error("Reservation management email is not configured.");
      }
      const token = await managementToken(
        config.managementTokenSecret,
        reservation.id,
      );
      const { data: stored, error } = await supabase.rpc(
        "set_reservation_manage_token",
        {
          requested_reservation_id: reservation.id,
          requested_manage_token: token,
        },
      );
      if (error || !stored) {
        throw error ?? new Error("Reservation management token was not stored.");
      }
      reservation.manage_url =
        `${config.siteUrl}/manage-reservation.html#token=${
          encodeURIComponent(token)
        }`;
    }
    ({ subject, text, html } = buildReservationConfirmationEmail(reservation));
  } else {
    const amount = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
    }).format(reservation.total_cents / 100);
    const arrival = formatMaineDateTime(reservation.starts_at);
    subject = "Your refund from The Barrens is complete";
    text =
      `Hello ${reservation.customer_name},\n\nSquare confirmed your full refund of ${amount} for the reservation that was scheduled for ${arrival}. The reservation is cancelled and the field time has been released.\n\nSorry to see you cancel. We hope to see ya next time!\n\nThe Barrens`;
    html =
      `<p>Hello ${escapeHtml(reservation.customer_name)},</p><p>Square confirmed your full refund of <strong>${amount}</strong> for the reservation that was scheduled for <strong>${arrival}</strong>.</p><p>The reservation is cancelled and the field time has been released.</p><p>Sorry to see you cancel. We hope to see ya next time!</p><p>The Barrens</p>`;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${config.resendApiKey}`,
      "Content-Type": "application/json",
      "Idempotency-Key":
        `reservation-email/${claim.email_type}/${reservation.id}`,
    },
    body: JSON.stringify({
      from: config.resendFromEmail,
      to: [reservation.customer_email],
      subject,
      text,
      html,
    }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || typeof payload?.id !== "string") {
    throw new Error(`Resend returned HTTP ${response.status}.`);
  }
  return payload.id as string;
}

export async function processReservationEmailOutbox(
  supabase: SupabaseClient,
  config: EmailConfig,
  limit = 25,
) {
  if (!config.resendApiKey || !config.resendFromEmail) {
    throw new Error("Reservation email delivery is not configured.");
  }

  let sent = 0;
  let failed = 0;
  for (let index = 0; index < limit; index += 1) {
    const claimToken = crypto.randomUUID();
    const { data, error } = await supabase.rpc(
      "claim_reservation_email_delivery",
      { requested_claim_token: claimToken },
    );
    if (error) throw error;
    const claim = data as EmailClaim;
    if (claim?.status === "empty") break;
    if (claim?.status !== "claimed" || !claim.outbox_id) {
      throw new Error("Email outbox returned an invalid claim.");
    }

    try {
      const messageId = await sendEmail(claim, config, supabase);
      const { data: completed, error: completionError } = await supabase.rpc(
        "complete_reservation_email_delivery",
        {
          requested_outbox_id: claim.outbox_id,
          requested_claim_token: claimToken,
          requested_message_id: messageId,
        },
      );
      if (completionError || !completed) {
        throw completionError ?? new Error("Email outbox claim was lost.");
      }
      sent += 1;
    } catch (error) {
      failed += 1;
      const message = error instanceof Error ? error.message : "Unknown error";
      const { error: failureError } = await supabase.rpc(
        "fail_reservation_email_delivery",
        {
          requested_outbox_id: claim.outbox_id,
          requested_claim_token: claimToken,
          requested_error: message,
        },
      );
      console.error("Reservation email delivery failed", {
        outboxId: claim.outbox_id,
        emailType: claim.email_type,
        message,
        failureRecorded: !failureError,
      });
    }
  }
  return { sent, failed };
}
