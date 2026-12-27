import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { unsubscribeLanding } from "../_shared/upick-alerts.ts";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const supabaseUrl = (Deno.env.get("SUPABASE_URL") ?? "").trim();
const serviceRoleKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").trim();
const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { persistSession: false },
});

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

// One-click link from queue emails: removes every waitlist entry for that
// email and passes any live claim to the next person in line.
Deno.serve(async (request) => {
  if (request.method !== "GET" && request.method !== "POST") {
    return new Response("Method not allowed.", { status: 405 });
  }
  if (!supabaseUrl || !serviceRoleKey) {
    return new Response("Leaving the waitlist is not configured.", { status: 503 });
  }
  const token = new URL(request.url).searchParams.get("token") ?? "";
  if (!UUID_PATTERN.test(token)) return redirect("invalid");

  const { data, error } = await supabase.rpc("leave_waitlist", {
    p_token: token.toLowerCase(),
  });
  if (error) {
    console.error("Leave waitlist failed", { code: error.code });
    return new Response("Leaving the waitlist is temporarily unavailable.", {
      status: 503,
    });
  }
  if (data) {
    const advanced = await supabase.rpc("advance_all_waitlist_queues");
    if (advanced.error) console.error("advance after leave failed", advanced.error.code);
  }
  return redirect(data ? "success" : "invalid");
});