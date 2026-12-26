import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { unsubscribeLanding } from "../_shared/upick-alerts.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

// Supabase serves Edge Function HTML as plain text, so the confirmation
// page lives on the site and this function redirects to it.
function redirect(status: "success" | "invalid") {
  return new Response(null, {
    status: 303,
    headers: {
      "Location": unsubscribeLanding(status),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

Deno.serve(async (request) => {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed.", { status: 405 });
  }
  if (!supabaseUrl || !serviceRoleKey) {
    return new Response("Unsubscribe is not configured.", { status: 503 });
  }
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!UUID_PATTERN.test(token)) return redirect("invalid");

  const { data, error } = await supabase
    .from("upick_alerts")
    .update({ status: "unsubscribed" })
    .eq("unsubscribe_token", token.toLowerCase())
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("U Pick alerts unsubscribe failed", { code: error.code });
    return new Response("Unsubscribe is temporarily unavailable.", {
      status: 503,
    });
  }
  return redirect(data ? "success" : "invalid");
});
