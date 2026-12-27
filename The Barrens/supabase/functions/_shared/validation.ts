export const MAX_PAYMENT_BODY_BYTES = 8_192;
export const MIN_FORM_COMPLETION_MS = 2_000;
export const MAX_FORM_AGE_MS = 60 * 60 * 1_000;

export const TIER_TYPES = [
  "standard",
  "private_standard",
  "private_presale",
] as const;
export type TierType = typeof TIER_TYPES[number];
export const VEHICLE_TYPES = ["car", "suv", "minivan", "unspecified"] as const;
export type VehicleType = typeof VEHICLE_TYPES[number];

export type ReservationHoldPayload = {
  slot_id: string;
  tier_type: TierType;
  adult_count: number;
  child_count: number;
  vehicle_type: VehicleType;
  guest_name: string;
  guest_email: string;
  guest_postal_code: string | null;
  turnstile_token: string;
  invite_token: string | null;
  website_url: string;
  form_rendered_at: number;
};

export type PaymentPayload = {
  reservation_id: string;
  source_id: string;
  verification_token: string;
};

export type ContactPayload = {
  name: string;
  email: string;
  message: string;
  turnstile_token: string;
  website_url: string;
  submission_id: string;
};

export const WAITLIST_PASS_TYPES = ["standard", "private"] as const;
export type WaitlistPassType = typeof WAITLIST_PASS_TYPES[number];

export type WaitlistPayload = {
  name: string;
  email: string;
  pass_type: WaitlistPassType;
  target_date: string;
  wave_time: string;
  wave_starts_at: string;
  turnstile_token: string;
  website_url: string;
  form_rendered_at: number;
  submission_id: string;
};

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SOURCE_ID_PATTERN = /^[\x21-\x7E]{1,256}$/;
const VERIFICATION_TOKEN_PATTERN = /^[\x21-\x7E]{1,2048}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const POSTAL_CODE_PATTERN = /^\d{5}(?:-\d{4})?$/;
const FORBIDDEN_MONEY_KEY = /(amount|price|discount)/i;
// deno-lint-ignore no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/;
const CONTACT_CONTROL_CHARACTERS =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function invalid<T>(error: string): ValidationResult<T> {
  return { ok: false, error };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasForbiddenMoneyKey(input: Record<string, unknown>) {
  return Object.keys(input).some((key) => FORBIDDEN_MONEY_KEY.test(key));
}

function normalizeGuest(input: Record<string, unknown>) {
  const guestName = typeof input.guest_name === "string"
    ? input.guest_name.trim().replace(/\s+/g, " ")
    : "";
  const guestEmail = typeof input.guest_email === "string"
    ? input.guest_email.trim().toLowerCase()
    : "";

  if (
    guestName.length < 1 || guestName.length > 120 ||
    CONTROL_CHARACTERS.test(guestName)
  ) {
    return {
      ok: false,
      error: "Please enter your name (up to 120 characters).",
    } as const;
  }
  if (
    guestEmail.length < 3 || guestEmail.length > 254 ||
    !EMAIL_PATTERN.test(guestEmail)
  ) {
    return { ok: false, error: "Please enter a valid email address." } as const;
  }
  return { ok: true, guestName, guestEmail } as const;
}

export function validateReservationHoldPayload(
  input: unknown,
  now = Date.now(),
): ValidationResult<ReservationHoldPayload> {
  if (!isRecord(input)) {
    return invalid("Reservation details are incomplete.");
  }
  if (hasForbiddenMoneyKey(input)) {
    return invalid("Monetary values are determined by the server.");
  }
  if (typeof input.website_url !== "string" || input.website_url !== "") {
    return invalid("Reservation could not be validated.");
  }
  if (
    typeof input.form_rendered_at !== "number" ||
    !Number.isFinite(input.form_rendered_at) ||
    !Number.isInteger(input.form_rendered_at)
  ) {
    return invalid("Reservation timing could not be validated.");
  }
  const formAge = now - (input.form_rendered_at as number);
  if (formAge < MIN_FORM_COMPLETION_MS || formAge > MAX_FORM_AGE_MS) {
    return invalid("Please review the reservation details and try again.");
  }

  const slotId = input.slot_id;
  if (typeof slotId !== "string" || !UUID_PATTERN.test(slotId)) {
    return invalid("Please choose an arrival time.");
  }
  const tierType = input.tier_type;
  if (
    typeof tierType !== "string" ||
    !(TIER_TYPES as readonly string[]).includes(tierType)
  ) {
    return invalid("Please choose a valid reservation type.");
  }

  const adultCount = input.adult_count;
  const childCount = input.child_count;
  if (
    !Number.isInteger(adultCount) || (adultCount as number) < 1 ||
    (adultCount as number) > 8
  ) {
    return invalid("Every party needs between one and eight adults.");
  }
  if (
    !Number.isInteger(childCount) || (childCount as number) < 0 ||
    (childCount as number) > 7
  ) {
    return invalid("Children must be between zero and seven.");
  }
  if ((adultCount as number) + (childCount as number) > 8) {
    return invalid("Reservations allow up to eight guests.");
  }
  if (
    tierType !== "standard" &&
    ((adultCount as number) > 5 ||
      (adultCount as number) + (childCount as number) > 8)
  ) {
    return invalid("Private Passes allow up to eight guests and five adults.");
  }
  const vehicleType = input.vehicle_type;
  if (
    typeof vehicleType !== "string" ||
    !(VEHICLE_TYPES as readonly string[]).includes(vehicleType)
  ) {
    return invalid("Please choose the vehicle your party will arrive in.");
  }
  const totalGuests = (adultCount as number) + (childCount as number);
  if (
    tierType === "standard" &&
    (vehicleType === "car" || vehicleType === "unspecified") &&
    totalGuests > 5
  ) {
    return invalid("Standard car reservations allow up to five guests.");
  }

  const guest = normalizeGuest(input);
  if (!guest.ok) return invalid(guest.error);
  const guestPostalCode = typeof input.guest_postal_code === "string"
    ? input.guest_postal_code.trim()
    : "";
  if (guestPostalCode && !POSTAL_CODE_PATTERN.test(guestPostalCode)) {
    return invalid("Please enter a valid five-digit home ZIP code.");
  }

  const turnstileToken = typeof input.turnstile_token === "string"
    ? input.turnstile_token.trim()
    : "";
  if (turnstileToken.length > 2048) {
    return invalid("Bot verification could not be validated.");
  }
  const inviteToken = typeof input.invite_token === "string" &&
      input.invite_token.trim()
    ? input.invite_token.trim()
    : null;
  if (inviteToken && inviteToken.length > 4096) {
    return invalid("Presale invitation is invalid.");
  }
  if (tierType === "private_presale" && !inviteToken) {
    return invalid("A valid presale invitation is required.");
  }

  return {
    ok: true,
    value: {
      slot_id: slotId.toLowerCase(),
      tier_type: tierType as TierType,
      adult_count: adultCount as number,
      child_count: childCount as number,
      vehicle_type: vehicleType as VehicleType,
      guest_name: guest.guestName,
      guest_email: guest.guestEmail,
      guest_postal_code: guestPostalCode || null,
      turnstile_token: turnstileToken,
      invite_token: inviteToken,
      website_url: "",
      form_rendered_at: input.form_rendered_at as number,
    },
  };
}

export function validatePaymentPayload(
  input: unknown,
): ValidationResult<PaymentPayload> {
  if (!isRecord(input)) {
    return invalid("Payment details are incomplete.");
  }
  if (hasForbiddenMoneyKey(input)) {
    return invalid("Monetary values are determined by the server.");
  }
  const reservationId = input.reservation_id;
  if (typeof reservationId !== "string" || !UUID_PATTERN.test(reservationId)) {
    return invalid("Reservation hold is invalid.");
  }
  const sourceId = input.source_id;
  if (typeof sourceId !== "string" || !SOURCE_ID_PATTERN.test(sourceId)) {
    return invalid("Card details could not be verified. Please try again.");
  }
  const verificationToken = input.verification_token;
  if (
    typeof verificationToken !== "string" ||
    !VERIFICATION_TOKEN_PATTERN.test(verificationToken)
  ) {
    return invalid("Buyer verification is required.");
  }

  return {
    ok: true,
    value: {
      reservation_id: reservationId.toLowerCase(),
      source_id: sourceId,
      verification_token: verificationToken,
    },
  };
}

export function validateContactPayload(
  input: unknown,
): ValidationResult<ContactPayload> {
  if (!isRecord(input)) {
    return invalid("Contact details are incomplete.");
  }
  if (typeof input.website_url !== "string" || input.website_url !== "") {
    return invalid("Contact details could not be validated.");
  }

  const guest = normalizeGuest({
    guest_name: input.name,
    guest_email: input.email,
  });
  if (!guest.ok) return invalid(guest.error);

  const message = typeof input.message === "string"
    ? input.message.trim()
    : "";
  if (
    message.length < 1 || message.length > 5_000 ||
    CONTACT_CONTROL_CHARACTERS.test(message)
  ) {
    return invalid("Please enter a message (up to 5,000 characters).");
  }

  const turnstileToken = typeof input.turnstile_token === "string"
    ? input.turnstile_token.trim()
    : "";
  if (!turnstileToken || turnstileToken.length > 2_048) {
    return invalid("Bot verification could not be validated.");
  }

  const submissionId = input.submission_id;
  if (typeof submissionId !== "string" || !UUID_PATTERN.test(submissionId)) {
    return invalid("Contact submission is invalid.");
  }

  return {
    ok: true,
    value: {
      name: guest.guestName,
      email: guest.guestEmail,
      message,
      turnstile_token: turnstileToken,
      website_url: "",
      submission_id: submissionId.toLowerCase(),
    },
  };
}

export function validateWaitlistPayload(
  input: unknown,
  now = Date.now(),
): ValidationResult<WaitlistPayload> {
  if (!isRecord(input)) {
    return invalid("Waitlist details are incomplete.");
  }
  if (typeof input.website_url !== "string" || input.website_url !== "") {
    return invalid("Waitlist details could not be validated.");
  }
  if (
    typeof input.form_rendered_at !== "number" ||
    !Number.isInteger(input.form_rendered_at)
  ) {
    return invalid("Waitlist timing could not be validated.");
  }
  const formAge = now - input.form_rendered_at;
  if (formAge < MIN_FORM_COMPLETION_MS || formAge > MAX_FORM_AGE_MS) {
    return invalid("Please review the waitlist details and try again.");
  }

  const guest = normalizeGuest({
    guest_name: input.name,
    guest_email: input.email,
  });
  if (!guest.ok) return invalid(guest.error);

  const passType = input.pass_type;
  if (
    typeof passType !== "string" ||
    !(WAITLIST_PASS_TYPES as readonly string[]).includes(passType)
  ) {
    return invalid("Please choose a valid pass type.");
  }

  const targetDate = input.target_date;
  if (typeof targetDate !== "string" || !DATE_PATTERN.test(targetDate)) {
    return invalid("Waitlist date is invalid.");
  }
  const [year, month, day] = targetDate.split("-").map(Number);
  const parsedDate = new Date(Date.UTC(year, month - 1, day));
  if (
    parsedDate.getUTCFullYear() !== year ||
    parsedDate.getUTCMonth() !== month - 1 ||
    parsedDate.getUTCDate() !== day
  ) {
    return invalid("Waitlist date is invalid.");
  }

  const waveTime = input.wave_time;
  if (typeof waveTime !== "string" || !TIME_PATTERN.test(waveTime)) {
    return invalid("Waitlist wave time is invalid.");
  }
  const waveStartsAt = input.wave_starts_at;
  const parsedWave = typeof waveStartsAt === "string"
    ? new Date(waveStartsAt)
    : new Date(NaN);
  if (
    !Number.isFinite(parsedWave.getTime()) ||
    parsedWave.getTime() <= now
  ) {
    return invalid("Waitlist wave is invalid.");
  }

  const turnstileToken = typeof input.turnstile_token === "string"
    ? input.turnstile_token.trim()
    : "";
  if (!turnstileToken || turnstileToken.length > 2_048) {
    return invalid("Bot verification could not be validated.");
  }
  const submissionId = input.submission_id;
  if (typeof submissionId !== "string" || !UUID_PATTERN.test(submissionId)) {
    return invalid("Waitlist submission is invalid.");
  }

  return {
    ok: true,
    value: {
      name: guest.guestName,
      email: guest.guestEmail,
      pass_type: passType as WaitlistPassType,
      target_date: targetDate,
      wave_time: waveTime,
      wave_starts_at: parsedWave.toISOString(),
      turnstile_token: turnstileToken,
      website_url: "",
      form_rendered_at: input.form_rendered_at,
      submission_id: submissionId.toLowerCase(),
    },
  };
}

const MAX_ALERT_SELECTIONS = 10;
// Arrival waves are fixed by the farm schedule.
const ALERT_WAVE_TIMES = ["06:00", "09:00", "12:00", "15:00", "18:00", "any"] as const;

export type UpickAlertJoinPayload = {
  email: string;
  pass_type: WaitlistPassType;
  preferred_date: string | null;
  name: string | null;
  selections: { date: string; wave_time: string }[];
  turnstile_token: string;
};

export type UpickAlertNotifyPayload = {
  pass_type: WaitlistPassType;
  opened_date: string | null;
  note: string;
};

export function validateIsoDate(value: unknown): string | null {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    ? value
    : null;
}

function normalizeAlertEmail(value: unknown) {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  return email.length >= 3 && email.length <= 254 &&
      EMAIL_PATTERN.test(email) && !CONTROL_CHARACTERS.test(email)
    ? email
    : null;
}

function normalizeAlertPassType(value: unknown): WaitlistPassType | null {
  return typeof value === "string" &&
      (WAITLIST_PASS_TYPES as readonly string[]).includes(value)
    ? value as WaitlistPassType
    : null;
}

export function validateUpickAlertJoinPayload(
  input: unknown,
): ValidationResult<UpickAlertJoinPayload> {
  if (!isRecord(input)) return invalid("Signup details are incomplete.");
  if (typeof input.website_url !== "string" || input.website_url !== "") {
    return invalid("Signup details could not be validated.");
  }
  const email = normalizeAlertEmail(input.email);
  if (!email) return invalid("Please enter a valid email address.");
  const passType = normalizeAlertPassType(input.pass_type);
  if (!passType) return invalid("Please choose a valid pass type.");

  let preferredDate: string | null = null;
  if (input.preferred_date !== null && input.preferred_date !== undefined) {
    preferredDate = validateIsoDate(input.preferred_date);
    if (!preferredDate) return invalid("Preferred date is invalid.");
  }

  const selections: { date: string; wave_time: string }[] = [];
  let name: string | null = null;
  if (input.selections !== undefined && input.selections !== null) {
    if (
      !Array.isArray(input.selections) ||
      input.selections.length > MAX_ALERT_SELECTIONS
    ) {
      return invalid(`Please choose up to ${MAX_ALERT_SELECTIONS} dates and times.`);
    }
    const seen = new Set<string>();
    for (const entry of input.selections) {
      const date = isRecord(entry) ? validateIsoDate(entry.date) : null;
      const waveTime = isRecord(entry) ? entry.wave_time : null;
      if (
        !date || typeof waveTime !== "string" ||
        !(ALERT_WAVE_TIMES as readonly string[]).includes(waveTime)
      ) {
        return invalid("A selected date or time is invalid.");
      }
      if (!seen.has(date + waveTime)) {
        seen.add(date + waveTime);
        selections.push({ date, wave_time: waveTime });
      }
    }
    if (selections.length > 0) {
      const guest = normalizeGuest({
        guest_name: input.name,
        guest_email: email,
      });
      if (!guest.ok) return invalid(guest.error);
      name = guest.guestName;
    }
  }
  const turnstileToken = typeof input.turnstile_token === "string"
    ? input.turnstile_token.trim()
    : "";
  if (!turnstileToken || turnstileToken.length > 2_048) {
    return invalid("Bot verification could not be validated.");
  }
  return {
    ok: true,
    value: {
      email,
      pass_type: passType,
      preferred_date: preferredDate,
      name,
      selections,
      turnstile_token: turnstileToken,
    },
  };
}

export function validateUpickAlertNotifyPayload(
  input: unknown,
): ValidationResult<UpickAlertNotifyPayload> {
  if (!isRecord(input)) return invalid("Notification details are incomplete.");
  const passType = normalizeAlertPassType(input.pass_type);
  if (!passType) return invalid("Please choose a valid pass type.");

  let openedDate: string | null = null;
  if (input.opened_date !== null && input.opened_date !== undefined) {
    openedDate = validateIsoDate(input.opened_date);
    if (!openedDate) return invalid("Opened date is invalid.");
  }

  let note = "";
  if (input.note !== null && input.note !== undefined) {
    if (typeof input.note !== "string") return invalid("Note is invalid.");
    note = input.note.trim();
    if (note.length > 500 || CONTACT_CONTROL_CHARACTERS.test(note)) {
      return invalid("Note must be 500 characters or fewer.");
    }
  }
  return {
    ok: true,
    value: { pass_type: passType, opened_date: openedDate, note },
  };
}

export async function hashBucketKey(
  prefix: string,
  value: string,
  salt: string,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${salt}:${prefix}:${value}`),
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `${prefix}:${hex}`;
}

function canonicalIp(value: string) {
  const candidate = value.trim();
  if (!candidate || candidate.length > 45) return null;

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(candidate)) {
    const octets = candidate.split(".").map(Number);
    if (octets.every((octet) => octet >= 0 && octet <= 255)) {
      return octets.join(".");
    }
    return null;
  }

  if (!candidate.includes(":") || !/^[0-9a-f:.]+$/i.test(candidate)) {
    return null;
  }
  try {
    const hostname = new URL(`http://[${candidate}]/`).hostname;
    return hostname.slice(1, -1).toLowerCase();
  } catch {
    return null;
  }
}

export function clientIpFrom(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for") ?? "";
  const trustedValue = forwarded.split(",").at(-1) ?? "";
  return canonicalIp(trustedValue);
}
