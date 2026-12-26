import {
  processWaitlistClaims,
  servePublic,
  stringField,
  supabase,
  TOKEN_PATTERN,
  TURNSTILE_ACTIONS,
} from "../_shared/manage-pass.ts";

servePublic({
  methods: "POST, OPTIONS",
  turnstileAction: TURNSTILE_ACTIONS.manage,
  rateLimits: (ctx) => [
    { scope: "waitlist-forfeit", value: stringField(ctx.body, "token"), max: 10, window: "1 hour" },
  ],
  handle: async (ctx) => {
    const token = stringField(ctx.body, "token");
    if (!TOKEN_PATTERN.test(token)) {
      return ctx.json({ error: "This waitlist link is invalid or has expired." }, 404);
    }
    const { data, error } = await supabase.rpc("forfeit_waitlist_claim", {
      p_token: token,
    });
    if (error) {
      console.error("forfeit_waitlist_claim failed", { code: error.code });
      return ctx.json({ error: "Something went wrong. Please try again." }, 500);
    }
    if (!data) {
      return ctx.json({ error: "This spot is no longer reserved for you." }, 409);
    }
    // Notify the next person in line right away.
    await processWaitlistClaims();
    return ctx.json({ ok: true });
  },
});
