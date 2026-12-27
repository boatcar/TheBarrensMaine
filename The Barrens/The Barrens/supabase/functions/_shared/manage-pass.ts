import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "./cors.ts";
import {
  clientIpFrom,
  hashBucketKey,
  MAX_PAYMENT_BODY_BYTES,
} from "./validation.ts";
import {
  type AlertEmail,
  brandedEmail,
  escapeHtml,
  leaveWaitlistUrl,
  paragraph,
  sendEmail,
  siteUrl,
} from "./upick-alerts.ts";

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
export const TURNSTILE_ACTIONS = {
  manage: "manage_pass",
  claim: "manage_claim",
  recover: "manage_recover",
} as const;

const SQUARE_API_VERSION = "2026-09-16";
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
const turnstileSecret = (Deno.env.get("TURNSTILE_SECRET_KEY") ?? "").trim();
const squareEnvironment = (Deno.env.get("SQUARE_ENVIRONMENT") ?? "")
  .trim()
  .toLowerCase();
const squareAccessToken = (Deno.env.get("SQUARE_ACCESS_TOKEN") ?? "").trim();
const tokenSecret = (Deno.env.get("RESERVATION_MANAGEMENT_TOKEN_SECRET") ?? "")
  .trim();
const staffEmail = (Deno.env.get("CONTACT_TO_EMAIL") ?? "").trim();
const rateLimitSalt = (Deno.env.get("RATE_LIMIT_SALT") ?? "").trim() ||
  serviceRoleKey;
const squareBaseUrl = squareEnvironment === "sandbox"
  ? "https://connect.squareupsandbox.com"
  : "https://connect.squareup.com";

export const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

function hostnameFrom(value: string) {
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

const allowedTurnstileHostnames = new Set<string>(
  [
    hostnameFrom(siteUrl),
    ...(squareEnvironment === "sandbox"
      ? (Deno.env.get("TURNSTILE_ALLOWED_HOSTNAMES") ?? "")
        .split(",")
        .map((value) => hostnameFrom(value.trim()))
      : []),
  ].filter((hostname): hostname is string => Boolean(hostname)),
);

// ---------------------------------------------------------------------------
// Tokens. Both are HMACs, so they can be recomputed (for "lost link" and for
// re-displaying a pending claim link) while only SHA-256 hashes are stored.
// ---------------------------------------------------------------------------

async function hmacToken(message: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(tokenSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)),
  );
  return btoa(String.fromCharCode(...signature))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

export function manageTokenFor(reservationId: string) {
  return hmacToken(`reservation-management:${reservationId}`);
}

export function claimTokenFor(reservationId: string, nonce: string) {
  return hmacToken(`reservation-claim:${reservationId}:${nonce}`);
}

export const manageUrl = (token: string) =>
  `${siteUrl}/manage?token=${encodeURIComponent(token)}`;
export const claimUrl = (token: string) =>
  `${siteUrl}/manage?claim=${encodeURIComponent(token)}`;

// ---------------------------------------------------------------------------
// Request plumbing shared by every guest endpoint
// ---------------------------------------------------------------------------

export type Ctx = {
  origin: string | null;
  request: Request;
  body: Record<string, unknown>;
  clientIp: string | null;
  json: (body: unknown, status?: number) => Response;
};

async function readJsonBody(request: Request) {
  if (Number(request.headers.get("content-length") ?? "0") > MAX_PAYMENT_BODY_BYTES) {
    return null;
  }
  const text = await request.text();
  if (text.length > MAX_PAYMENT_BODY_BYTES) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function verifyTurnstile(
  token: string,
  action: string,
  remoteIp: string | null,
) {
  const body = new URLSearchParams({ secret: turnstileSecret, response: token });
  if (remoteIp) body.set("remoteip", remoteIp);
  try {
    const response = await fetch(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
      { method: "POST", body },
    );
    if (!response.ok) return false;
    const result = await response.json();
    return result.success === true && result.action === action &&
      typeof result.hostname === "string" &&
      allowedTurnstileHostnames.has(result.hostname.toLowerCase());
  } catch (error) {
    console.error("Turnstile verification failed", error);
    return false;
  }
}

async function consumeRateLimit(
  bucket: string,
  maxHits: number,
  window: string,
) {
  const { data, error } = await supabase.rpc("consume_rate_limit", {
    requested_bucket: bucket,
    requested_max_hits: maxHits,
    requested_window: window,
  });
  if (error) throw error;
  return data === true;
}

export type RateRule = { scope: string; value: string | null; max: number; window: string };

export function stringField(body: Record<string, unknown>, key: string, max = 256) {
  const value = body[key];
  return typeof value === "string" && value.length <= max ? value.trim() : "";
}

export function validEmail(value: string) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// Maps database exceptions to a safe public message.
export function publicError(message: string) {
  const table: Array<[string, number, string]> = [
    ["INVALID_MANAGE_TOKEN", 404, "This pass link is invalid or has expired."],
    ["INVALID_CLAIM_TOKEN", 404, "This transfer link is invalid or has expired."],
    ["TRANSFER_WINDOW_CLOSED", 409, "Transfers closed 24 hours before the reservation time."],
    ["TRANSFER_NOT_AVAILABLE", 409, "A transfer has already been started or completed for this pass."],
    ["TRANSFER_NOT_PENDING", 409, "This transfer is no longer available."],
    ["RESERVATION_NOT_TRANSFERABLE", 409, "This pass can't be transferred right now."],
    ["RESERVATION_NOT_OFFERABLE", 409, "This pass can't be offered to the waitlist right now."],
    ["WAVE_STARTED", 409, "This reservation time has already started."],
    ["OFFER_NOT_ACTIVE", 409, "This pass is not currently offered to the waitlist."],
    ["REPLACEMENT_IN_CHECKOUT", 409, "A guest is currently checking out for your spot."],
    ["INVALID_CLAIM_DETAILS", 400, "Please enter a valid name, email and phone number."],
  ];
  for (const [code, status, error] of table) {
    if (message.includes(code)) return { status, error };
  }
  return { status: 500, error: "Something went wrong. Please try again." };
}

type HandlerOptions = {
  methods: string;
  // Turnstile action to enforce (omit for read-only endpoints).
  turnstileAction?: string;
  rateLimits: (ctx: Ctx) => Promise<RateRule[]> | RateRule[];
  handle: (ctx: Ctx) => Promise<Response>;
};

export function servePublic(options: HandlerOptions) {
  Deno.serve(async (request) => {
    const origin = request.headers.get("Origin");
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(origin, options.methods),
      });
    }
    const json = (body: unknown, status = 200) =>
      sharedJsonResponse(body, status, origin, options.methods);
    if (!options.methods.split(",").map((m) => m.trim()).includes(request.method)) {
      return json({ error: "Method not allowed." }, 405);
    }
    if (!isOriginConfigured() || !isAllowedOrigin(origin)) {
      return json({ error: "Origin not allowed." }, 403);
    }
    if (
      !supabaseUrl || !serviceRoleKey || !tokenSecret || !turnstileSecret ||
      allowedTurnstileHostnames.size === 0
    ) {
      return json({ error: "This service is not configured." }, 503);
    }

    let body: Record<string, unknown> = {};
    if (request.method === "POST") {
      const parsed = await readJsonBody(request);
      if (!parsed) return json({ error: "Request body is invalid." }, 400);
      body = parsed;
    } else {
      const url = new URL(request.url);
      for (const key of ["token", "claim"]) {
        const value = url.searchParams.get(key);
        if (value) body[key] = value;
      }
    }

    const clientIp = clientIpFrom(request);
    const ctx: Ctx = { origin, request, body, clientIp, json };

    if (options.turnstileAction) {
      const turnstileToken = stringField(body, "turnstile_token", 2048);
      if (
        !turnstileToken ||
        !await verifyTurnstile(turnstileToken, options.turnstileAction, clientIp)
      ) {
        return json(
          { error: "Bot verification failed. Please refresh and try again." },
          400,
        );
      }
    }

    try {
      const rules = await options.rateLimits(ctx);
      if (clientIp) {
        rules.push({ scope: "ip", value: clientIp, max: 30, window: "15 minutes" });
      }
      for (const rule of rules) {
        if (!rule.value) continue;
        const bucket = await hashBucketKey(
          `manage-${rule.scope}`,
          rule.value,
          rateLimitSalt,
        );
        if (!await consumeRateLimit(bucket, rule.max, rule.window)) {
          return json({ error: "Too many attempts. Please wait and try again." }, 429);
        }
      }
    } catch (error) {
      console.error("Manage pass rate limit failed", error);
      return json({ error: "This service is temporarily unavailable." }, 503);
    }

    try {
      return await options.handle(ctx);
    } catch (error) {
      console.error("Manage pass handler failed", error);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  });
}

export async function rpcOrError(
  ctx: Ctx,
  name: string,
  args: Record<string, unknown>,
) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) {
    const mapped = publicError(error.message ?? "");
    if (mapped.status === 500) console.error(`${name} failed`, { code: error.code });
    return { data: null, response: ctx.json({ error: mapped.error }, mapped.status) };
  }
  return { data, response: null };
}

// ---------------------------------------------------------------------------
// Emails
// ---------------------------------------------------------------------------

export function formatMaineDateTime(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function passLabel(experience: string) {
  return experience === "private" ? "Private Barrens Pass" : "Barrens Field Pass";
}

export function simpleEmail(
  to: string,
  subject: string,
  paragraphs: string[],
  action?: { url: string; label: string },
  unsubscribe?: string,
): AlertEmail {
  const text = paragraphs.join("\n\n") +
    (action ? `\n\n${action.label}: ${action.url}` : "") + "\n\nThe Barrens";
  const html = brandedEmail({
    preheader: paragraphs[0] ?? subject,
    eyebrow: "Your pass",
    headline: subject,
    bodyHtml: paragraphs.map((p) => paragraph(escapeHtml(p))).join(""),
    button: action,
    unsubscribe,
  });
  return { to, subject, text, html };
}
export async function trySend(message: AlertEmail, key: string) {
  try {
    const sent = await sendEmail(message, key);
    if (!sent) console.error("Manage pass email was not sent", { key });
    return sent;
  } catch (error) {
    console.error("Manage pass email failed", { key, error });
    return false;
  }
}

// ---------------------------------------------------------------------------
// Waitlist queue worker. Advances every offered spot to the next person in
// line (expiring lapsed 24-hour windows) and emails each new claimant once.
// ---------------------------------------------------------------------------

type PendingWaitlistClaim = {
  claim_id: string;
  token: string;
  email: string;
  name: string | null;
  leave_token: string | null;
  experience: string;
  wave_starts_at: string;
  expires_at: string;
};

type OfferNotice = {
  name: string | null;
  email: string;
  experience: string;
  pass_number: number | null;
  wave_starts_at: string;
};

function offerPassLabel(notice: OfferNotice) {
  return passLabel(notice.experience) +
    (notice.pass_number ? ` - #${notice.pass_number} of 20` : "");
}

// Tells the guest their offer is live and what happens next.
export async function sendOfferStartedEmail(reservationId: string) {
  try {
    const { data } = await supabase.rpc("get_offer_notice", {
      requested_reservation_id: reservationId,
    });
    const notice = data as OfferNotice | null;
    if (!notice?.email) return;
    const manageLink = manageUrl(await manageTokenFor(reservationId));
    await trySend(
      simpleEmail(
        notice.email,
        "Your spot is offered to the waitlist",
        [
          `${notice.name ? `Hi ${notice.name}, y` : "Y"}our ${offerPassLabel(notice)} for ${
            formatMaineDateTime(notice.wave_starts_at)
          } is now offered to guests on the waitlist.`,
          "You keep your pass unless another guest books your spot. If someone does, you will get an email and your full payment is refunded. You can take the offer back from your pass page at any time before then.",
        ],
        { url: manageLink, label: "Manage my pass" },
      ),
      `offer-started-${reservationId}-${Date.now()}`,
    );
  } catch (error) {
    console.error("Offer started email failed", error);
  }
}

// An offer nobody claimed lapses when the wave starts; the guest keeps the pass.
async function processExpiredOffers() {
  const { data, error } = await supabase.rpc("expire_past_waitlist_offers");
  if (error) {
    console.error("expire offers failed", error.code);
    return;
  }
  for (const offer of (data ?? []) as (OfferNotice & { id: string })[]) {
    await trySend(
      simpleEmail(
        offer.email,
        "Your offer ended — your pass is still yours",
        [
          `${offer.name ? `Hi ${offer.name}, n` : "N"}o one claimed your ${offerPassLabel(offer)} spot for ${
            formatMaineDateTime(offer.wave_starts_at)
          }, so the offer has ended.`,
          "Your pass is unchanged and no refund was issued. We look forward to seeing you in the fields.",
        ],
      ),
      `offer-ended-${offer.id}`,
    );
  }
}

export async function processWaitlistClaims() {
  const result = { advanced: 0, emailed: 0 };
  try {
    await processExpiredOffers();
    const advanced = await supabase.rpc("advance_all_waitlist_queues");
    if (advanced.error) console.error("advance waitlist failed", advanced.error.code);
    else result.advanced = Number(advanced.data) || 0;

    const { data, error } = await supabase.rpc("get_pending_waitlist_claim_emails");
    if (error) {
      console.error("waitlist claim emails failed", error.code);
      return result;
    }
    for (const claim of (data ?? []) as PendingWaitlistClaim[]) {
      const sent = await trySend(
        simpleEmail(
          claim.email,
          `You're first in line for a ${passLabel(claim.experience)}`,
          [
            `${claim.name ? `Hi ${claim.name}, a` : "A"} spot opened for ${
              formatMaineDateTime(claim.wave_starts_at)
            } and you're first in line on the waitlist.`,
            `It's reserved for you until ${
              formatMaineDateTime(claim.expires_at)
            }. Book it with this same email address, or pass on it and the next person in line is notified. If the time runs out, the spot moves on automatically.`,
          ],
          {
            url: `${siteUrl}/manage?waitlist=${encodeURIComponent(claim.token)}`,
            label: "Claim this spot",
          },
          claim.leave_token ? leaveWaitlistUrl(claim.leave_token) : undefined,
        ),
        `waitlist-claim-${claim.claim_id}`,
      );
      if (sent) {
        await supabase.rpc("mark_waitlist_claim_emailed", { p_claim_id: claim.claim_id });
        result.emailed += 1;
      }
    }
  } catch (error) {
    console.error("Waitlist claim worker failed", error);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Relinquish refund worker. Buyer B's payment has settled; Buyer A's full
// refund is issued here with a deterministic idempotency key, so it is safe to
// run from both the webhook and the reconcile worker. A failure never touches
// Buyer B's booking.
// ---------------------------------------------------------------------------

type PendingRelinquishRefund = {
  reservation_id: string;
  payment_id: string;
  amount_cents: number;
  customer_name: string;
  customer_email: string;
  starts_at: string;
};

export async function processRelinquishRefunds() {
  if (!squareAccessToken || !["sandbox", "production"].includes(squareEnvironment)) {
    return { refunded: 0, failed: 0 };
  }
  const { data, error } = await supabase.rpc("get_pending_relinquish_refunds");
  if (error) throw error;
  const pending = Array.isArray(data) ? data as PendingRelinquishRefund[] : [];
  let refunded = 0;
  let failed = 0;

  for (const item of pending) {
    let response: Response;
    try {
      response = await fetch(`${squareBaseUrl}/v2/refunds`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${squareAccessToken}`,
          "Content-Type": "application/json",
          "Square-Version": SQUARE_API_VERSION,
        },
        body: JSON.stringify({
          idempotency_key: `relinquish-refund-${item.reservation_id}`,
          payment_id: item.payment_id,
          amount_money: { amount: item.amount_cents, currency: "USD" },
          reason: "Spot claimed from waitlist",
        }),
      });
    } catch (networkError) {
      // Leave pending; the next worker run retries with the same key.
      console.error("Relinquish refund network error", networkError);
      failed += 1;
      continue;
    }

    const result = await response.json().catch(() => null);
    const refund = result?.refund;
    if (response.ok && refund && typeof refund.id === "string" &&
        refund.payment_id === item.payment_id &&
        typeof refund.status === "string" &&
        typeof refund.updated_at === "string" &&
        Number.isSafeInteger(refund.amount_money?.amount)) {
      const { error: recordError } = await supabase.rpc("reconcile_square_refund", {
        requested_payment_id: refund.payment_id,
        requested_refund_id: refund.id,
        requested_refund_status: refund.status,
        requested_refund_amount: refund.amount_money.amount,
        requested_updated_at: refund.updated_at,
      });
      if (recordError) {
        console.error("Relinquish refund could not be recorded", {
          reservationId: item.reservation_id,
          refundId: refund.id,
        });
        failed += 1;
        continue;
      }
      refunded += 1;
      await trySend(
        simpleEmail(
          item.customer_email,
          "Your spot was claimed — your refund is on the way",
          [
            `Hello ${item.customer_name},`,
            `Another guest claimed your spot for ${formatMaineDateTime(item.starts_at)}. Your full refund was submitted to Square, and your bank may take several business days to post it.`,
          ],
        ),
        `relinquish-refund-email-${item.reservation_id}`,
      );
    } else if (response.status >= 400 && response.status < 500) {
      console.error("Relinquish refund rejected", {
        reservationId: item.reservation_id,
        status: response.status,
      });
      await supabase.rpc("mark_relinquish_refund_manual_review", {
        p_reservation_id: item.reservation_id,
        p_error: `Square HTTP ${response.status}: ${
          JSON.stringify(result?.errors ?? null).slice(0, 300)
        }`,
      });
      failed += 1;
      if (staffEmail) {
        await trySend(
          simpleEmail(
            staffEmail,
            "Action needed: waitlist refund failed",
            [
              `The automatic refund for reservation ${item.reservation_id} (${item.customer_name}, ${item.customer_email}) could not be issued. Buyer B's booking is unaffected.`,
              `Refund it manually in Square. Amount: $${(item.amount_cents / 100).toFixed(2)}.`,
            ],
          ),
          `relinquish-refund-staff-${item.reservation_id}`,
        );
      }
    } else {
      console.error("Relinquish refund transient failure", {
        reservationId: item.reservation_id,
        status: response.status,
      });
      failed += 1;
    }
  }
  return { refunded, failed };
}
