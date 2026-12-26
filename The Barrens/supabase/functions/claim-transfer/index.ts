import {
  formatMaineDateTime,
  passLabel,
  rpcOrError,
  servePublic,
  simpleEmail,
  stringField,
  TOKEN_PATTERN,
  trySend,
  TURNSTILE_ACTIONS,
  validEmail,
} from "../_shared/manage-pass.ts";
import { buildReservationConfirmationEmail } from "../_shared/reservation-confirmation.ts";
import { sendEmail } from "../_shared/upick-alerts.ts";

servePublic({
  methods: "POST, OPTIONS",
  turnstileAction: TURNSTILE_ACTIONS.claim,
  rateLimits: (ctx) => [
    { scope: "claim-token", value: stringField(ctx.body, "claim"), max: 10, window: "1 hour" },
  ],
  handle: async (ctx) => {
    const claim = stringField(ctx.body, "claim");
    const name = stringField(ctx.body, "name", 120);
    const email = stringField(ctx.body, "email", 254).toLowerCase();
    const phone = stringField(ctx.body, "phone", 32);
    if (!TOKEN_PATTERN.test(claim)) {
      return ctx.json({ error: "This transfer link is invalid or has expired." }, 400);
    }
    if (
      ctx.body.accepted_rules !== true || name.length < 1 ||
      !validEmail(email) || phone.replace(/\D/g, "").length < 7
    ) {
      return ctx.json(
        { error: "Please enter your name, email and phone, and accept the pass rules." },
        400,
      );
    }

    const { data, response } = await rpcOrError(ctx, "complete_reservation_transfer", {
      p_claim_token: claim,
      p_name: name,
      p_email: email,
      p_phone: phone,
    });
    if (response) return response;

    const t = data as {
      reservation_id: string;
      experience: "standard" | "private";
      starts_at: string;
      adult_count: number;
      child_count: number;
      total_cents: number;
      from_name: string;
      from_email: string;
      to_name: string;
      to_email: string;
    };

    // Buyer A: transfer receipt.
    await trySend(
      simpleEmail(t.from_email, "Your pass was transferred", [
        `Hello ${t.from_name},`,
        `Your ${passLabel(t.experience)} for ${
          formatMaineDateTime(t.starts_at)
        } was transferred to ${t.to_name}. The pass is no longer yours, and no payment was moved.`,
      ]),
      `transfer-receipt-${t.reservation_id}`,
    );

    // Buyer B: fresh confirmation with no manage or transfer link.
    try {
      const confirmation = buildReservationConfirmationEmail({
        id: t.reservation_id,
        customer_name: t.to_name,
        customer_email: t.to_email,
        starts_at: t.starts_at,
        experience: t.experience,
        adult_count: t.adult_count,
        child_count: t.child_count,
        total_cents: t.total_cents,
        receipt_url: null,
        manage_url: null,
      });
      await sendEmail(
        { to: t.to_email, ...confirmation },
        `transfer-confirmation-${t.reservation_id}`,
      );
    } catch (error) {
      console.error("Transfer confirmation email failed", error);
    }

    return ctx.json({ ok: true });
  },
});
