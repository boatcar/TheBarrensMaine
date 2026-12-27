import {
  rpcOrError,
  servePublic,
  stringField,
  supabase,
  TOKEN_PATTERN,
  processWaitlistClaims,
  sendOfferStartedEmail,
  TURNSTILE_ACTIONS,
} from "../_shared/manage-pass.ts";

servePublic({
  methods: "POST, OPTIONS",
  turnstileAction: TURNSTILE_ACTIONS.manage,
  rateLimits: (ctx) => [
    { scope: "offer-token", value: stringField(ctx.body, "token"), max: 10, window: "1 hour" },
  ],
  handle: async (ctx) => {
    const token = stringField(ctx.body, "token");
    if (!TOKEN_PATTERN.test(token)) {
      return ctx.json({ error: "This pass link is invalid or has expired." }, 400);
    }

    const { data, response } = await rpcOrError(ctx, "offer_spot_to_waitlist", {
      p_manage_token: token,
    });
    if (response) return response;
    const offer = data as {
      reservation_id: string;
      experience: string;
      wave_starts_at: string;
    };

    await sendOfferStartedEmail(offer.reservation_id);

    // The queue notifies one person at a time; the worker emails them.
    let notified = 0;
    try {
      await supabase.rpc("advance_waitlist_queue", { p_offer_id: offer.reservation_id });
      notified = (await processWaitlistClaims()).emailed;
    } catch (error) {
      console.error("Offer waitlist advance failed", error);
    }

    return ctx.json({ ok: true, notified });
  },
});
