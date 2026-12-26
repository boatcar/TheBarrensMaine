import {
  formatMaineDateTime,
  manageTokenFor,
  manageUrl,
  passLabel,
  servePublic,
  simpleEmail,
  stringField,
  supabase,
  trySend,
  TURNSTILE_ACTIONS,
  validEmail,
} from "../_shared/manage-pass.ts";

const GENERIC = {
  ok: true,
  message:
    "If we found an upcoming reservation for that email, we sent the pass link.",
};

type Target = {
  id: string;
  starts_at: string;
  experience: string;
  customer_name: string;
};

// Always answers the same way so email addresses can't be enumerated.
servePublic({
  methods: "POST, OPTIONS",
  turnstileAction: TURNSTILE_ACTIONS.recover,
  rateLimits: (ctx) => [
    {
      scope: "recover-email",
      value: stringField(ctx.body, "email", 254).toLowerCase(),
      max: 3,
      window: "1 hour",
    },
  ],
  handle: async (ctx) => {
    const email = stringField(ctx.body, "email", 254).toLowerCase();
    if (!validEmail(email)) {
      return ctx.json({ error: "Please enter a valid email address." }, 400);
    }

    const { data, error } = await supabase.rpc("get_manage_link_targets", {
      p_email: email,
    });
    if (error) {
      console.error("Manage link lookup failed", { code: error.code });
      return ctx.json(GENERIC);
    }

    const targets = Array.isArray(data) ? data as Target[] : [];
    const lines: string[] = [];
    for (const target of targets) {
      const token = await manageTokenFor(target.id);
      const { data: stored } = await supabase.rpc(
        "set_reservation_manage_token",
        { requested_reservation_id: target.id, requested_manage_token: token },
      );
      if (!stored) continue;
      lines.push(
        `${passLabel(target.experience)} — ${
          formatMaineDateTime(target.starts_at)
        }: ${manageUrl(token)}`,
      );
    }
    if (lines.length > 0) {
      await trySend(
        simpleEmail(email, "Your Manage My Pass link", [
          "Here is the link to manage your pass. Keep it private — anyone with the link can transfer or offer your spot.",
          ...lines,
        ]),
        `manage-link-${email}-${Math.floor(Date.now() / 600000)}`,
      );
    }
    return ctx.json(GENERIC);
  },
});
