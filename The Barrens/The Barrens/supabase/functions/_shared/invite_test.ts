import {
  assertEquals,
  assertExists,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { verifyPresaleInvite } from "./invite.ts";

function base64Url(value: Uint8Array | string) {
  const bytes = typeof value === "string"
    ? new TextEncoder().encode(value)
    : value;
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function signInvite(payload: Record<string, unknown>, secret: string) {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const encodedPayload = base64Url(JSON.stringify(payload));
  const input = `${header}.${encodedPayload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(input)),
  );
  return `${input}.${base64Url(signature)}`;
}

Deno.test("verifies signed, unexpired presale invite claims", async () => {
  const secret = "test-secret-with-sufficient-entropy";
  const token = await signInvite({
    jti: "invite-001",
    exp: 2_000_000_000,
    email: "Guest@Example.com",
  }, secret);
  const claims = await verifyPresaleInvite(token, secret, 1_900_000_000);
  assertExists(claims);
  assertEquals(claims.jti, "invite-001");
  assertEquals(claims.email, "guest@example.com");
});

Deno.test("rejects expired or incorrectly signed invites", async () => {
  const token = await signInvite({
    jti: "invite-002",
    exp: 100,
  }, "correct-secret");
  assertEquals(await verifyPresaleInvite(token, "correct-secret", 101), null);
  assertEquals(await verifyPresaleInvite(token, "wrong-secret", 1), null);
});
