import {
  claimTokenFor,
  claimUrl,
  formatMaineDateTime,
  passLabel,
  rpcOrError,
  servePublic,
  simpleEmail,
  stringField,
  supabase,
  TOKEN_PATTERN,
  trySend,
  TURNSTILE_ACTIONS,
  validEmail,
} from "../_shared/manage-pass.ts";

servePublic({
  methods: "POST, OPTIONS",
  turnstileAction: TURNSTILE_ACTIONS.manage,
  rateLimits: (ctx) => [
    { scope: "transfer-token", value: stringField(ctx.body, "token"), max: 10, window: "1 hour" },
  ],
  handle: async (ctx) => {
    const token = stringField(ctx.body, "token");
    const friendName = stringField(ctx.body, "friend_name", 120);
    const friendEmail = stringField(ctx.body, "friend_email", 254).toLowerCase();
    if (!TOKEN_PATTERN.test(token)) {
      return ctx.json({ error: "This pass link is invalid or has expired." }, 400);
    }
    if (!friendName) {
      return ctx.json({ error: "Please enter your friend's name." }, 400);
    }
    if (!friendEmail || !validEmail(friendEmail)) {
      return ctx.json({ error: "Please enter your friend's valid email address." }, 400);
    }

    const { data, response } = await rpcOrError(ctx, "begin_reservation_transfer", {
      p_manage_token: token,
      p_to_name: friendName || null,
      p_to_email: friendEmail || null,
    });
    if (response) return response;

    const started = data as {
      reservation_id: string;
      nonce: string;
      starts_at: string;
      experience: string;
      from_name: string;
    };
    const claim = await claimTokenFor(started.reservation_id, started.nonce);
    const { data: stored, error } = await supabase.rpc(
      "store_transfer_claim_token",
      { p_reservation_id: started.reservation_id, p_claim_token: claim },
    );
    if (error || !stored) {
      await supabase.rpc("cancel_reservation_transfer", { p_manage_token: token });
      return ctx.json({ error: "The transfer could not be started. Please try again." }, 500);
    }

    const url = claimUrl(claim);
    if (friendEmail) {
      await trySend(
        simpleEmail(
          friendEmail,
          `${started.from_name} is sending you a pass to The Barrens`,
          [
            `${friendName ? `Hi ${friendName}, ` : ""}${started.from_name} wants to transfer their ${
              passLabel(started.experience)
            } for ${formatMaineDateTime(started.starts_at)} to you.`,
            "Open the link to accept it and enter your details.",
          ],
          { url, label: "Accept the pass" },
        ),
        `transfer-invite-${started.reservation_id}-${started.nonce}`,
      );
    }
    return ctx.json({ ok: true, claim_url: url, emailed: Boolean(friendEmail) });
  },
});
