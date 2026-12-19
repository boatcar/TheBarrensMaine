type InviteClaims = {
  jti: string;
  exp: number;
  email: string | null;
};

function decodeBase64Url(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array) {
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

export async function verifyPresaleInvite(
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<InviteClaims | null> {
  const parts = token.split(".");
  if (parts.length !== 3 || !secret) return null;

  try {
    const header = JSON.parse(
      new TextDecoder().decode(decodeBase64Url(parts[0])),
    );
    const payload = JSON.parse(
      new TextDecoder().decode(decodeBase64Url(parts[1])),
    );
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const expected = new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
      ),
    );
    if (!constantTimeEqual(expected, decodeBase64Url(parts[2]))) return null;
    if (
      typeof payload.jti !== "string" || !payload.jti ||
      !Number.isInteger(payload.exp) || payload.exp <= nowSeconds
    ) {
      return null;
    }
    if (payload.email !== undefined && typeof payload.email !== "string") {
      return null;
    }
    return {
      jti: payload.jti,
      exp: payload.exp,
      email: payload.email?.trim().toLowerCase() || null,
    };
  } catch {
    return null;
  }
}
