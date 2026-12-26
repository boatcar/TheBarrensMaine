import {
  assert,
  assertEquals,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  clientIpFrom,
  validateContactPayload,
  validatePaymentPayload,
  validateReservationHoldPayload,
  validateWaitlistPayload,
} from "./validation.ts";

const now = Date.UTC(2026, 11, 17);
const validHold = {
  slot_id: "69d1269e-2242-4a17-9d70-99e89a640ca9",
  tier_type: "standard",
  adult_count: 2,
  child_count: 1,
  vehicle_type: "car",
  guest_name: "Test Guest",
  guest_email: "guest@example.com",
  guest_postal_code: "04981",
  turnstile_token: "verified-token",
  invite_token: null,
  website_url: "",
  form_rendered_at: now - 3_000,
};

Deno.test("accepts a valid server-priced hold payload", () => {
  const result = validateReservationHoldPayload(validHold, now);
  assert(result.ok);
  if (result.ok) {
    assertEquals(result.value.guest_email, "guest@example.com");
    assertEquals(result.value.guest_postal_code, "04981");
    assertEquals(result.value.tier_type, "standard");
  }
});

Deno.test("accepts an omitted home ZIP and rejects malformed ZIP values", () => {
  const omitted = validateReservationHoldPayload({
    ...validHold,
    guest_postal_code: null,
  }, now);
  assert(omitted.ok);
  if (omitted.ok) {
    assertEquals(omitted.value.guest_postal_code, null);
  }
  assertEquals(
    validateReservationHoldPayload({
      ...validHold,
      guest_postal_code: "ABCDE",
    }, now).ok,
    false,
  );
});

Deno.test("rejects monetary override attributes", () => {
  const result = validateReservationHoldPayload({
    ...validHold,
    price_override: -100,
  }, now);
  assertEquals(result.ok, false);
  if (!result.ok) {
    assertEquals(result.error, "Monetary values are determined by the server.");
  }
});

Deno.test("rejects honeypot and submissions faster than two seconds", () => {
  assertEquals(
    validateReservationHoldPayload({
      ...validHold,
      website_url: "https://bot.example",
    }, now).ok,
    false,
  );
  assertEquals(
    validateReservationHoldPayload({
      ...validHold,
      form_rendered_at: now - 1_999,
    }, now).ok,
    false,
  );
});

Deno.test("requires a presale invite token", () => {
  const result = validateReservationHoldPayload({
    ...validHold,
    tier_type: "private_presale",
  }, now);
  assertEquals(result.ok, false);
});

Deno.test("enforces vehicle and private party limits", () => {
  assertEquals(
    validateReservationHoldPayload({
      ...validHold,
      adult_count: 4,
      child_count: 2,
      vehicle_type: "car",
    }, now).ok,
    false,
  );
  assertEquals(
    validateReservationHoldPayload({
      ...validHold,
      adult_count: 4,
      child_count: 4,
      vehicle_type: "suv",
    }, now).ok,
    true,
  );
  assertEquals(
    validateReservationHoldPayload({
      ...validHold,
      tier_type: "private_standard",
      adult_count: 6,
      child_count: 0,
      vehicle_type: "minivan",
    }, now).ok,
    false,
  );
});

Deno.test("payment payload requires 3DS verification and rejects amounts", () => {
  assertEquals(
    validatePaymentPayload({
      reservation_id: validHold.slot_id,
      source_id: "cnon:card-token",
      verification_token: "buyer-verification-token",
    }).ok,
    true,
  );
  assertEquals(
    validatePaymentPayload({
      reservation_id: validHold.slot_id,
      source_id: "cnon:card-token",
    }).ok,
    false,
  );
  assertEquals(
    validatePaymentPayload({
      reservation_id: validHold.slot_id,
      source_id: "cnon:card-token",
      verification_token: "buyer-verification-token",
      amount: 1,
    }).ok,
    false,
  );
});

Deno.test("accepts a valid contact payload", () => {
  const result = validateContactPayload({
    name: "Test Guest",
    email: "GUEST@example.com",
    message: "I would like to learn more about the farm.",
    turnstile_token: "verified-token",
    website_url: "",
    submission_id: validHold.slot_id,
  });
  assert(result.ok);
  if (result.ok) {
    assertEquals(result.value.email, "guest@example.com");
  }
});

Deno.test("contact payload rejects bots and missing verification", () => {
  assertEquals(
    validateContactPayload({
      name: "Test Guest",
      email: "guest@example.com",
      message: "Hello",
      turnstile_token: "verified-token",
      website_url: "bot",
      submission_id: validHold.slot_id,
    }).ok,
    false,
  );
  assertEquals(
    validateContactPayload({
      name: "Test Guest",
      email: "guest@example.com",
      message: "Hello",
      turnstile_token: "",
      website_url: "",
      submission_id: validHold.slot_id,
    }).ok,
    false,
  );
});

Deno.test("contact payload bounds message length", () => {
  assertEquals(
    validateContactPayload({
      name: "Test Guest",
      email: "guest@example.com",
      message: "x".repeat(5_001),
      turnstile_token: "verified-token",
      website_url: "",
      submission_id: validHold.slot_id,
    }).ok,
    false,
  );
});

Deno.test("accepts a normalized sold-out waitlist payload", () => {
  const result = validateWaitlistPayload({
    name: "  Test   Guest ",
    email: "GUEST@example.com",
    pass_type: "standard",
    target_date: "2027-08-02",
    wave_time: "09:00",
    wave_starts_at: "2027-08-02T09:00:00-04:00",
    turnstile_token: "verified-token",
    website_url: "",
    form_rendered_at: now - 3_000,
    submission_id: validHold.slot_id,
  }, now);
  assert(result.ok);
  if (result.ok) {
    assertEquals(result.value.name, "Test Guest");
    assertEquals(result.value.email, "guest@example.com");
    assertEquals(result.value.wave_time, "09:00");
  }
});

Deno.test("waitlist payload rejects bots, open-ended times, and past waves", () => {
  const payload = {
    name: "Test Guest",
    email: "guest@example.com",
    pass_type: "private",
    target_date: "2027-08-02",
    wave_time: "09:00",
    wave_starts_at: "2027-08-02T09:00:00-04:00",
    turnstile_token: "verified-token",
    website_url: "",
    form_rendered_at: now - 3_000,
    submission_id: validHold.slot_id,
  };
  assertEquals(
    validateWaitlistPayload({ ...payload, website_url: "bot" }, now).ok,
    false,
  );
  assertEquals(
    validateWaitlistPayload({ ...payload, wave_time: "9 AM" }, now).ok,
    false,
  );
  assertEquals(
    validateWaitlistPayload({
      ...payload,
      wave_starts_at: "2020-08-02T09:00:00-04:00",
    }, now).ok,
    false,
  );
});

Deno.test("uses the trusted end of a valid forwarded IP chain", () => {
  const request = new Request("https://example.com", {
    headers: {
      "x-forwarded-for": "192.0.2.1, 2001:db8::1",
      "cf-connecting-ip": "198.51.100.9",
    },
  });
  assertEquals(clientIpFrom(request), "2001:db8::1");
});

Deno.test("rejects malformed forwarded IP addresses", () => {
  const request = new Request("https://example.com", {
    headers: { "x-forwarded-for": "203.0.113.8, attacker-controlled" },
  });
  assertEquals(clientIpFrom(request), null);
});
