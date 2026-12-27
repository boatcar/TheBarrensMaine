export const ARRIVAL_ADDRESS =
  "6 Blueberry Lane, Stockton Springs, Maine";

export type ReservationConfirmation = {
  id: string;
  customer_name: string;
  customer_email: string;
  starts_at: string;
  experience: "standard" | "private";
  adult_count: number;
  child_count: number;
  total_cents: number;
  receipt_url: string | null;
  manage_url?: string | null;
  pass_number?: number | null;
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
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
    timeZoneName: "short",
  }).format(new Date(value));
}

function safeReceiptUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function buildReservationConfirmationEmail(
  reservation: ReservationConfirmation,
) {
  const arrival = formatMaineDateTime(reservation.starts_at);
  const end = formatMaineDateTime(
    new Date(
      new Date(reservation.starts_at).getTime() + 2 * 60 * 60 * 1000,
    ).toISOString(),
  );
  const experience = reservation.experience === "private"
    ? `Private Barrens Pass${
      reservation.pass_number
        ? ` ${String(reservation.pass_number).padStart(2, "0")}/20`
        : ""
    }`
    : "Standard field access";
  const party = `${reservation.adult_count} adult${
    reservation.adult_count === 1 ? "" : "s"
  }, ${reservation.child_count} child${
    reservation.child_count === 1 ? "" : "ren"
  }`;
  const total = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(reservation.total_cents / 100);
  const receiptUrl = safeReceiptUrl(reservation.receipt_url);
  const manageUrl = safeReceiptUrl(reservation.manage_url ?? null);
  const directionsUrl =
    `https://www.google.com/maps/search/?api=1&query=${
      encodeURIComponent(ARRIVAL_ADDRESS)
    }`;
  const policyText = reservation.experience === "private"
    ? "Private Barrens Passes are final sale. You can transfer your pass for free until 24 hours before your reservation time, or offer it to the waitlist for a refund if another guest claims it."
    : manageUrl
    ? "Full refunds are available online until 72 hours before arrival. You can also transfer your pass or offer it to the waitlist from Manage My Pass."
    : "";
  const receiptText = receiptUrl ? `\nReceipt: ${receiptUrl}` : "";
  const receiptHtml = receiptUrl
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="padding: 0 0 14px;"><a href="${
      escapeHtml(receiptUrl)
    }" style="display: inline-block; width: 100%; max-width: 360px; box-sizing: border-box; padding: 14px 22px; border: 2px solid #1d261f; border-radius: 6px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 15px; font-weight: 700; line-height: 20px; text-align: center; text-decoration: none;">View Square receipt</a></td></tr></table>`
    : "";
  const manageText = manageUrl
    ? `\nManage My Pass: ${manageUrl}`
    : "";
  const manageHtml = manageUrl
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr><td align="center" style="padding: 0 0 14px;"><a href="${
      escapeHtml(manageUrl)
    }" style="display: inline-block; width: 100%; max-width: 360px; box-sizing: border-box; padding: 14px 22px; border: 2px solid #1d261f; border-radius: 6px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 15px; font-weight: 700; line-height: 20px; text-align: center; text-decoration: none;">Manage My Pass</a></td></tr></table>`
    : "";

  return {
    subject: "Your U-Pick reservation at The Barrens is confirmed",
    text:
      `Hello ${reservation.customer_name},\n\nYour reservation is confirmed.\n\nConfirmation: ${reservation.id}\nExperience: ${experience}\nArrival: ${arrival}\nPicking window ends: ${end}\nParty: ${party}\nAmount paid: ${total}\n\nArrival address:\n${ARRIVAL_ADDRESS}\nDirections: ${directionsUrl}${receiptText}${manageText}\n\nPlease arrive at your selected time. Arriving late does not extend your two-hour field window. Guests must leave the fields by dusk. ${policyText} For weather questions, email hello@thebarrensmaine.com.\n\nThe Barrens`,
    html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Reservation confirmed</title>
</head>
<body style="margin: 0; padding: 0; background-color: #f3efe8;">
  <div style="display: none; max-height: 0; overflow: hidden; opacity: 0; color: transparent;">Your U-Pick reservation is confirmed. Your private arrival details are inside.</div>
  <table data-email-template="reservation-confirmation-v2" role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; background-color: #f3efe8;">
    <tr>
      <td align="center" style="padding: 28px 12px;">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="width: 100%; max-width: 600px; border-collapse: separate; border-spacing: 0; background-color: #ffffff; border-radius: 12px; overflow: hidden; box-shadow: 0 8px 26px rgba(29, 38, 31, 0.10);">
          <tr>
            <td align="center" style="padding: 30px 28px 26px; background-color: #1d261f; border-bottom: 5px solid #e3a044;">
              <img src="https://thebarrensmaine.com/images/barrens-logo.png" width="180" alt="The Barrens" style="display: block; width: 180px; max-width: 100%; height: auto; margin: 0 auto; border: 0; color: #ffffff; font-family: Georgia, 'Times New Roman', serif; font-size: 24px; font-weight: 700;">
              <div style="padding-top: 12px; color: #f3efe8; font-family: Arial, Helvetica, sans-serif; font-size: 11px; font-weight: 700; letter-spacing: 2px; line-height: 16px; text-transform: uppercase;">Wild Maine blueberries &bull; Stockton Springs</div>
            </td>
          </tr>
          <tr>
            <td style="padding: 40px 42px 12px;">
              <div style="margin: 0 0 10px; color: #8b3028; font-family: Arial, Helvetica, sans-serif; font-size: 12px; font-weight: 700; letter-spacing: 1.7px; line-height: 18px; text-transform: uppercase;">Reservation confirmed</div>
              <h1 style="margin: 0 0 18px; color: #1d261f; font-family: Georgia, 'Times New Roman', serif; font-size: 36px; font-weight: 400; line-height: 42px;">Your time in the fields is saved.</h1>
              <p style="margin: 0 0 26px; color: #46584b; font-family: Arial, Helvetica, sans-serif; font-size: 16px; line-height: 26px;">Hello ${
      escapeHtml(reservation.customer_name)
    }, your payment is complete and your U-Pick reservation is officially confirmed.</p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; border: 1px solid #d9d0bf; border-radius: 8px; background-color: #fbfaf6;">
                <tr>
                  <td colspan="2" style="padding: 18px 20px 12px; color: #1d261f; font-family: Georgia, 'Times New Roman', serif; font-size: 21px; font-weight: 700; line-height: 27px;">Reservation details</td>
                </tr>
                <tr>
                  <td style="width: 38%; padding: 8px 10px 8px 20px; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 19px; vertical-align: top;">Experience</td>
                  <td style="padding: 8px 20px 8px 10px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; line-height: 20px; vertical-align: top;">${
      escapeHtml(experience)
    }</td>
                </tr>
                <tr>
                  <td style="padding: 8px 10px 8px 20px; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 19px; vertical-align: top;">Arrival</td>
                  <td style="padding: 8px 20px 8px 10px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; line-height: 20px; vertical-align: top;">${
      escapeHtml(arrival)
    }</td>
                </tr>
                <tr>
                  <td style="padding: 8px 10px 8px 20px; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 19px; vertical-align: top;">Window ends</td>
                  <td style="padding: 8px 20px 8px 10px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; line-height: 20px; vertical-align: top;">${
      escapeHtml(end)
    }</td>
                </tr>
                <tr>
                  <td style="padding: 8px 10px 8px 20px; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 19px; vertical-align: top;">Party</td>
                  <td style="padding: 8px 20px 8px 10px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; line-height: 20px; vertical-align: top;">${
      escapeHtml(party)
    }</td>
                </tr>
                <tr>
                  <td style="padding: 8px 10px 18px 20px; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 19px; vertical-align: top;">Amount paid</td>
                  <td style="padding: 8px 20px 18px 10px; color: #1d261f; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; line-height: 20px; vertical-align: top;">${
      escapeHtml(total)
    }</td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; margin-top: 22px; border-left: 5px solid #e3a044; background-color: #e5dcc7;">
                <tr>
                  <td style="padding: 20px 22px;">
                    <div style="margin: 0 0 6px; color: #8b3028; font-family: Arial, Helvetica, sans-serif; font-size: 11px; font-weight: 700; letter-spacing: 1.5px; line-height: 16px; text-transform: uppercase;">Private arrival address</div>
                    <div style="color: #1d261f; font-family: Georgia, 'Times New Roman', serif; font-size: 23px; font-weight: 700; line-height: 31px;">${
      escapeHtml(ARRIVAL_ADDRESS)
    }</div>
                    <div style="padding-top: 7px; color: #46584b; font-family: Arial, Helvetica, sans-serif; font-size: 12px; line-height: 18px;">Please keep this address within your reservation party.</div>
                  </td>
                </tr>
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; margin-top: 24px;">
                <tr>
                  <td align="center" style="padding: 0 0 14px;">
                    <a href="${
      escapeHtml(directionsUrl)
    }" style="display: inline-block; width: 100%; max-width: 360px; box-sizing: border-box; padding: 15px 22px; border: 2px solid #1d261f; border-radius: 6px; background-color: #1d261f; color: #ffffff; font-family: Arial, Helvetica, sans-serif; font-size: 15px; font-weight: 700; line-height: 20px; text-align: center; text-decoration: none;">Open directions</a>
                  </td>
                </tr>
              </table>
              ${receiptHtml}
              ${manageHtml}

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width: 100%; margin-top: 14px; border-top: 1px solid #d9d0bf;">
                <tr>
                  <td style="padding: 24px 0 10px; color: #1d261f; font-family: Georgia, 'Times New Roman', serif; font-size: 21px; font-weight: 700; line-height: 28px;">Before you arrive</td>
                </tr>
                <tr>
                  <td style="padding: 0 0 10px; color: #46584b; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 22px;"><strong style="color: #1d261f;">Arrive on time.</strong> A late arrival does not extend your two-hour picking window.</td>
                </tr>
                <tr>
                  <td style="padding: 0 0 10px; color: #46584b; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 22px;"><strong style="color: #1d261f;">Plan for the weather.</strong> We pick outdoors, so comfortable shoes and sun or rain protection are recommended.</td>
                </tr>
                <tr>
                  <td style="padding: 0 0 4px; color: #46584b; font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 22px;"><strong style="color: #1d261f;">Leave by dusk.</strong> All guests must be out of the fields before dark.</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding: 25px 36px 30px; background-color: #efe8dc; border-top: 1px solid #d9d0bf;">
              <p style="margin: 0 0 8px; color: #46584b; font-family: Arial, Helvetica, sans-serif; font-size: 13px; line-height: 20px;">Questions, changes, or weather concerns?</p>
              <p style="margin: 0 0 16px; font-family: Arial, Helvetica, sans-serif; font-size: 14px; font-weight: 700; line-height: 20px;"><a href="mailto:hello@thebarrensmaine.com" style="color: #8b3028; text-decoration: underline;">hello@thebarrensmaine.com</a></p>
              <p style="margin: 0 0 5px; color: #1d261f; font-family: Georgia, 'Times New Roman', serif; font-size: 18px; font-weight: 700; line-height: 24px;">The Barrens</p>
              <p style="margin: 0 0 12px; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 11px; line-height: 17px;">Wild blueberry U-Pick in Stockton Springs, Maine</p>
              <p style="margin: 0; color: #687b6e; font-family: Arial, Helvetica, sans-serif; font-size: 10px; line-height: 16px;">Confirmation ${escapeHtml(reservation.id)}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
  };
}
