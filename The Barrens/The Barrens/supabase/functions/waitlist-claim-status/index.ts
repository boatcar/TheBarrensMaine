import {
  rpcOrError,
  servePublic,
  stringField,
  TOKEN_PATTERN,
} from "../_shared/manage-pass.ts";

servePublic({
  methods: "POST, OPTIONS",
  rateLimits: (ctx) => [
    { scope: "waitlist-status", value: stringField(ctx.body, "token"), max: 60, window: "1 hour" },
  ],
  handle: async (ctx) => {
    const token = stringField(ctx.body, "token");
    if (!TOKEN_PATTERN.test(token)) {
      return ctx.json({ error: "This waitlist link is invalid or has expired." }, 404);
    }
    const { data, response } = await rpcOrError(ctx, "get_waitlist_claim", {
      p_token: token,
    });
    if (response) return response;
    if (!data) {
      return ctx.json({ error: "This waitlist link is invalid or has expired." }, 404);
    }
    return ctx.json(data);
  },
});
