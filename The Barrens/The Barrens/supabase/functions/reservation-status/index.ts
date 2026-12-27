import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import {
  corsHeaders as sharedCorsHeaders,
  isAllowedOrigin,
  isOriginConfigured,
  jsonResponse as sharedJsonResponse,
} from "../_shared/cors.ts";

const ALLOWED_METHODS = "GET, OPTIONS";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

function jsonResponse(body: unknown, status: number, origin: string | null) {
  return sharedJsonResponse(body, status, origin, ALLOWED_METHODS);
}

Deno.serve(async (request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: sharedCorsHeaders(origin, ALLOWED_METHODS),
    });
  }
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed." }, 405, origin);
  }
  if (!isOriginConfigured() || !isAllowedOrigin(origin)) {
    return jsonResponse({ error: "Origin not allowed." }, 403, origin);
  }
  const reservationId = new URL(request.url).searchParams.get("id") ?? "";
  if (!UUID_PATTERN.test(reservationId)) {
    return jsonResponse({ error: "Reservation ID is invalid." }, 400, origin);
  }

  const { data, error } = await supabase.rpc("get_reservation_status", {
    requested_reservation_id: reservationId,
  }).maybeSingle();
  if (error) {
    console.error("Reservation status lookup failed", error);
    return jsonResponse(
      { error: "Status is temporarily unavailable." },
      503,
      origin,
    );
  }
  if (!data) {
    return jsonResponse({ error: "Reservation was not found." }, 404, origin);
  }
  const { data: passNumber } = await supabase.rpc(
    "get_reservation_pass_number",
    { requested_reservation_id: reservationId },
  );
  return jsonResponse({ ...data, pass_number: passNumber ?? null }, 200, origin);
});
