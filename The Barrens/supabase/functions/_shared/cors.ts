// Shared origin allow-list for browser-facing reservation functions.
// SITE_URL is the production origin; ALLOWED_ORIGINS optionally adds
// comma-separated preview/staging origins (for example a *.pages.dev URL).

function normalizeOrigin(value: string): string | null {
  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

const primaryOrigin = normalizeOrigin(Deno.env.get("SITE_URL") ?? "");
const extraOrigins = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map(normalizeOrigin)
  .filter((origin): origin is string => Boolean(origin));

export const allowedOrigins = new Set<string>(
  [primaryOrigin, ...extraOrigins].filter((origin): origin is string =>
    Boolean(origin)
  ),
);

export function isOriginConfigured() {
  return allowedOrigins.size > 0;
}

export function isAllowedOrigin(origin: string | null) {
  return Boolean(origin && allowedOrigins.has(origin));
}

export function corsHeaders(origin: string | null, methods: string) {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers":
      "authorization, content-type, accept, x-request-id, x-reservation-token",
    "Access-Control-Allow-Methods": methods,
    "Access-Control-Max-Age": "600",
    "Cache-Control": "no-store",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  // Only echo an origin that is on the allow-list; otherwise omit the header so
  // browsers on other origins are blocked by their own CORS enforcement.
  if (isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin as string;
  }
  return headers;
}

export function jsonResponse(
  body: unknown,
  status: number,
  origin: string | null,
  methods: string,
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin, methods),
      "Content-Type": "application/json",
    },
  });
}
