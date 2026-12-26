import {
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
} from "../_shared/manage-pass.ts";
import { siteUrl } from "../_shared/upick-alerts.ts";

type WaitlistRow = {
  id: string;
  name: string | null;
  email: string;
  wave_time: string | null;
};

function maineParts(iso: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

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

    // Alert the matching per-wave waitlist (first come, first served).
    let notified = 0;
    try {
      const { date, time } = maineParts(offer.wave_starts_at);
      const { data: rows } = await supabase
        .from("waitlist")
        .select("id, name, email, wave_time")
        .eq("pass_type", offer.experience)
        .eq("target_date", date);
      const matches = ((rows ?? []) as WaitlistRow[]).filter((row) =>
        !row.wave_time || row.wave_time.slice(0, 5) === time
      );
      const seen = new Set<string>();
      const link = `${siteUrl}/reservations.html?experience=${offer.experience}`;
      for (const row of matches) {
        const email = row.email.toLowerCase();
        if (seen.has(email)) continue;
        seen.add(email);
        const sent = await trySend(
          simpleEmail(
            email,
            `A ${passLabel(offer.experience)} just opened up`,
            [
              `${row.name ? `Hi ${row.name}, a` : "A"} spot opened for ${
                formatMaineDateTime(offer.wave_starts_at)
              }.`,
              "Spots are first-come, first-served and are not held for waitlist members.",
            ],
            { url: link, label: "Reserve this spot" },
          ),
          `offer-alert-${offer.reservation_id}-${row.id}`,
        );
        if (sent) notified += 1;
      }
      if (matches.length > 0) {
        await supabase
          .from("waitlist")
          .update({ notified_at: new Date().toISOString() })
          .in("id", matches.map((row) => row.id));
      }
    } catch (error) {
      console.error("Offer waitlist alert failed", error);
    }

    return ctx.json({ ok: true, notified });
  },
});
