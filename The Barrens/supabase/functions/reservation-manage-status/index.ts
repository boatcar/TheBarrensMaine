import {
  claimTokenFor,
  claimUrl,
  rpcOrError,
  servePublic,
  stringField,
  TOKEN_PATTERN,
} from "../_shared/manage-pass.ts";

// Read-only display metadata for /manage. Never returns email, phone,
// Square IDs, or the internal reservation id.
servePublic({
  methods: "GET, POST, OPTIONS",
  rateLimits: () => [],
  handle: async (ctx) => {
    const token = stringField(ctx.body, "token");
    const claim = stringField(ctx.body, "claim");
    if (
      (!token && !claim) || (token && !TOKEN_PATTERN.test(token)) ||
      (claim && !TOKEN_PATTERN.test(claim))
    ) {
      return ctx.json({ error: "This pass link is invalid or has expired." }, 400);
    }

    const { data, response } = await rpcOrError(ctx, "get_manage_status", {
      p_manage_token: token || null,
      p_claim_token: token ? null : claim,
    });
    if (response) return response;
    if (!data) {
      return ctx.json({ error: "This pass link is invalid or has expired." }, 404);
    }

    const { id, transfer_nonce: nonce, ...display } = data as Record<
      string,
      unknown
    >;
    let pendingClaimUrl: string | null = null;
    if (
      display.mode === "manage" && display.transfer_status === "pending_claim" &&
      typeof id === "string" && typeof nonce === "string"
    ) {
      pendingClaimUrl = claimUrl(await claimTokenFor(id, nonce));
    }
    return ctx.json({ reservation: { ...display, claim_url: pendingClaimUrl } });
  },
});
