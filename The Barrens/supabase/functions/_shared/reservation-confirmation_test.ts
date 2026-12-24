import {
  assert,
  assertStringIncludes,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  ARRIVAL_ADDRESS,
  buildReservationConfirmationEmail,
} from "./reservation-confirmation.ts";

Deno.test("builds a private post-confirmation reservation email", () => {
  const email = buildReservationConfirmationEmail({
    id: "69d1269e-2242-4a17-9d70-99e89a640ca9",
    customer_name: "Guest <Test>",
    customer_email: "guest@example.com",
    starts_at: "2027-08-02T10:00:00.000Z",
    experience: "standard",
    adult_count: 2,
    child_count: 1,
    total_cents: 3000,
    receipt_url: "https://square.example/receipt",
  });

  assertStringIncludes(email.subject, "confirmed");
  assertStringIncludes(email.text, ARRIVAL_ADDRESS);
  assertStringIncludes(email.text, "Monday, August 2, 2027");
  assertStringIncludes(email.text, "$30.00");
  assertStringIncludes(email.html, "Guest &lt;Test&gt;");
  assertStringIncludes(email.html, "https://square.example/receipt");
  assertStringIncludes(
    email.html,
    'data-email-template="reservation-confirmation-v2"',
  );
  assertStringIncludes(email.html, "background-color: #1d261f");
  assertStringIncludes(email.html, "Private arrival address");
  assertStringIncludes(email.html, "Open directions");
  assertStringIncludes(email.html, "View Square receipt");
  assertStringIncludes(
    email.html,
    "https://thebarrensmaine.com/images/barrens-logo.png",
  );
});

Deno.test("does not render a non-HTTPS receipt link", () => {
  const email = buildReservationConfirmationEmail({
    id: "69d1269e-2242-4a17-9d70-99e89a640ca9",
    customer_name: "Guest",
    customer_email: "guest@example.com",
    starts_at: "2027-08-02T10:00:00.000Z",
    experience: "private",
    adult_count: 1,
    child_count: 0,
    total_cents: 30000,
    receipt_url: "javascript:alert(1)",
  });

  assert(!email.html.includes("javascript:"));
  assert(!email.text.includes("javascript:"));
  assert(!email.html.includes("View Square receipt"));
});
