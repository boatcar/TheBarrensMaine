import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";

const ALLOWED_METHODS = "GET, OPTIONS";
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

function corsHeaders(origin: string | null) {
  return sharedCorsHeaders(origin, ALLOWED_METHODS);
}

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return sharedJsonResponse(body, status, origin, ALLOWED_METHODS);
}

async function getAvailability(origin: string | null) {
  const { data, error } = await supabase.rpc("get_reservation_availability");
  if (error) throw error;
  return jsonResponse(
    data ?? { slots: [], privateBookedWaves: [] },
    200,
    origin,
  );
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(origin) });
  }
  if (!isOriginConfigured()) {
    console.error(
      "SITE_URL is not set; browser requests cannot be authorised.",
    );
    return jsonResponse(
      { error: "Reservations are not configured." },
      503,
      origin,
    );
  }
  // Availability contains no customer data, so requests without an Origin
  // (monitoring, curl) are fine; browsers on foreign origins are rejected.
  if (origin && !isAllowedOrigin(origin)) {
    return jsonResponse({ error: "Origin not allowed." }, 403, origin);
  }

  try {
    if (request.method === "GET") return await getAvailability(origin);
    return jsonResponse({ error: "Method not allowed." }, 405, origin);
  } catch (error) {
    console.error("Reservation request failed", error);
    return jsonResponse(
      { error: "Reservation service is temporarily unavailable." },
      500,
      origin,
    );
  }
});
