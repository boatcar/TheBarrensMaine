import {
  rpcOrError,
  servePublic,
  stringField,
  TOKEN_PATTERN,
  TURNSTILE_ACTIONS,
} from "../_shared/manage-pass.ts";

servePublic({
  methods: "POST, OPTIONS",
  turnstileAction: TURNSTILE_ACTIONS.manage,
  rateLimits: (ctx) => [
    { scope: "cancel-token", value: stringField(ctx.body, "token"), max: 20, window: "1 hour" },
  ],
  handle: async (ctx) => {
    const token = stringField(ctx.body, "token");
    if (!TOKEN_PATTERN.test(token)) {
      return ctx.json({ error: "This pass link is invalid or has expired." }, 400);
    }
    const { response } = await rpcOrError(ctx, "cancel_reservation_transfer", {
      p_manage_token: token,
    });
    return response ?? ctx.json({ ok: true });
  },
});
