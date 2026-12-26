# Reservation deployment

## First deployment

1. Check whether the project is fresh in the Supabase SQL Editor:

   ```sql
   SELECT
       to_regclass('public.reservation_slots') AS reservation_slots,
       to_regclass('public.reservations') AS reservations,
       to_regprocedure(
           'public.create_reservation_hold(uuid,text,text,integer,integer,text)'
       ) AS hold_function;
   ```

   Run `reservation_schema.sql` only when all three results are `NULL`. For an
   existing project, use a migration instead of rerunning the fresh schema.
2. Run `add_square_webhook_reconciliation.sql`. It adds idempotent Square event
   tracking and ordered payment/refund reconciliation.
3. Run `add_payment_rate_limits.sql`. It adds the `consume_rate_limit` function
   the payment function uses to throttle card-testing attempts per IP and email.
   The payment function fails closed (HTTP 503) if this is missing.
4. Run `harden_reservation_infrastructure.sql`. It moves all internal state into
   `app_private`, adds server-owned pricing, single-use presale invites,
   ten-minute holds, webhook integrity checks, an accounting ledger with no
   database-enforced allocation percentage, and the one-minute hold sweeper.
   For a project that has already run the hardened migration, run
   `update_reservation_business_rules.sql` to apply the finalized pricing,
   vehicle, wave-capacity, presale-cutoff, and accounting rules.
5. Run `verify_hardened_infrastructure.sql`. It tests private-schema isolation,
   server pricing, ten-minute holds, mutual exclusion, one-time presale invites,
   exact webhook payment matching, replay freshness, and nullable downstream
   foundation allocations, then rolls back all test data. The result must include
   `PASS: hardened reservation infrastructure checks succeeded`.
6. Run `add_admin_rescheduling.sql`, then
   `verify_admin_rescheduling.sql`. The verification must include
   `PASS: admin rescheduling checks succeeded`.
7. Run `verify_payment_confirmation_race.sql`. The result must include
   `PASS: payment confirmation race checks succeeded`.
8. Run `verify_payment_rate_limits.sql`. The result must include
   `PASS: payment rate limit checks succeeded`.
   Then run `add_reservation_confirmation_email.sql` followed by
   `verify_reservation_confirmation_email.sql`. The verification must include
   `PASS: reservation confirmation email checks succeeded`.
9. Run `add_reservation_contact_postal_code.sql`, then
   `verify_reservation_contact_postal_code.sql`. The verification must include
   `PASS: reservation contact postal code checks succeeded`. The migration
   preserves home ZIP values as text, including leading zeros, and keeps them
   inside the private reservation schema. Then run
   `add_reservation_hold_abuse_limits.sql` followed by
   `verify_reservation_hold_abuse_limits.sql`. The verification must include
   `PASS: reservation hold abuse-limit checks succeeded`.
10. Run `add_standard_booked_waves_availability.sql` so the Private Pass
    calendar can disable waves and dates occupied by standard reservations.
    Then run `add_reservation_cancellation_lifecycle.sql` followed by
    `verify_reservation_cancellation_lifecycle.sql`. The verification must
    include `PASS: reservation cancellation lifecycle checks succeeded`.
    Then run `add_reliable_square_processing.sql` followed by
    `verify_reliable_square_processing.sql`. The verification must include
    `PASS: reliable Square processing checks succeeded`.
    Run `add_reservation_check_in.sql` followed by
    `verify_reservation_check_in.sql`. The verification must include
    `PASS: reservation check-in checks succeeded`.
    Then run `add_sold_out_waitlist.sql` followed by
    `verify_sold_out_waitlist.sql`. The verification must include
    `PASS: sold-out waitlist checks succeeded`.
11. Run `seed_reservation_slots.sql`. It idempotently creates 520 vehicle slots
   across 130 August 2027 Monday-Saturday waves, plus one mutually exclusive
   Private Pass option per wave. All inventory starts with `is_open = false`.
12. Open only dates that are ready to sell by updating `is_open` for the approved
   date range. Each two-hour wave has one `private` row at `wave_starts_at` and
   four `standard` rows with distinct arrival times inside that wave.
13. Install the Supabase CLI, link the project, and set the server secrets:

   ```powershell
   supabase login
   supabase link --project-ref PROJECT_REF
   supabase secrets set SQUARE_ACCESS_TOKEN=... SQUARE_LOCATION_ID=... SQUARE_ENVIRONMENT=production SITE_URL=https://thebarrensmaine.com TURNSTILE_SECRET_KEY=... PRIVATE_PASS_INVITE_JWT_SECRET=... RESERVATION_MANAGEMENT_TOKEN_SECRET=... RECONCILIATION_SECRET=... RESEND_API_KEY=re_... RESEND_FROM_EMAIL="The Barrens <website@thebarrensmaine.com>" CONTACT_TO_EMAIL=hello@thebarrensmaine.com RESERVATION_MANAGEMENT_ENABLED=true
   ```

   Optional secrets:

   - `ALLOWED_ORIGINS` - comma-separated extra browser origins that may call
     the functions, for example a Cloudflare Pages preview URL
     (`https://the-barrens.pages.dev`). `SITE_URL` is always allowed.
   - `RATE_LIMIT_SALT` - any long random string used to hash IPs and emails in
     the rate-limit table. Defaults to the service role key if unset.
   - `TURNSTILE_ALLOWED_HOSTNAMES` - comma-separated preview or localhost
     hostnames accepted only while `SQUARE_ENVIRONMENT=sandbox`. Production
     accepts only the hostname from `SITE_URL`.
   - `RESERVATION_MANAGEMENT_ENABLED` - set to `true` to include guest
     management links in confirmation emails. When enabled,
     `RESERVATION_MANAGEMENT_TOKEN_SECRET` is required and must be a dedicated
     long random value. Keep it stable so retried emails contain the same link.

14. Deploy the reservation functions (the `_shared` folder is bundled automatically):

   ```powershell
   supabase functions deploy reservations
   supabase functions deploy create-reservation-hold
   supabase functions deploy reservation-status
   supabase functions deploy process-square-payment
   supabase functions deploy square-webhook
   supabase functions deploy reconcile-square-payments
   supabase functions deploy admin
   supabase functions deploy contact
   supabase functions deploy reservation-management
   supabase functions deploy join-waitlist
   supabase functions deploy join-upick-alerts
   supabase functions deploy notify-upick-alerts
   supabase functions deploy unsubscribe-upick-alerts
   ```

   U Pick alerts (the "Join Waitlist" modal on `/reservations`) are separate
   from the per-wave waitlist. Run `add_upick_alerts.sql`, then
   `verify_upick_alerts.sql`, which must print
   `PASS: U Pick alerts checks succeeded`. `join-upick-alerts` uses the
   Turnstile action `upick_alerts`; `notify-upick-alerts` requires staff admin
   auth and accepts `{ "pass_type": "standard|private", "opened_date":
   "YYYY-MM-DD", "note": "..." }`; `unsubscribe-upick-alerts` redirects to
   `waitlist-unsubscribed.html`. Set `THE_BARRENS_UPICK_ALERTS_API` in
   `reservation-config.js` to the `join-upick-alerts` URL. Alerts are
   first-come, first-served and never hold a spot.

   The contact function verifies Turnstile, applies IP/email rate limits, and
   reports success only after Resend returns a message ID. The sender domain
   must be verified in Resend. After a signed Square webhook confirms payment,
   the webhook function claims and sends one idempotent reservation email. The
   email includes the private arrival address. Payment and completed-refund
   emails are written to a private outbox, claimed idempotently, and retried
   with backoff by the reconciliation worker.
   The waitlist function accepts signups only for waves that the server confirms
   are sold out. It uses the dedicated Turnstile action
   `reservation_waitlist`, applies IP/email rate limits, and writes with the
   service role. Anonymous clients have no direct table insert permission.

15. In Square Developer Dashboard, create a webhook subscription with this exact
    notification URL:

   ```text
   https://PROJECT_REF.supabase.co/functions/v1/square-webhook
   ```

   Subscribe to `payment.created`, `payment.updated`, `refund.created`, and
   `refund.updated`. Add the subscription's signature key and exact notification
   URL to Supabase Edge Function secrets as `SQUARE_WEBHOOK_SIGNATURE_KEY` and
   `SQUARE_WEBHOOK_NOTIFICATION_URL`. Never expose the signature key in browser code.
16. Send a Square test notification. The webhook must return HTTP 200 and create
    a completed row in `app_private.processed_webhooks`.
17. Set the explicit Square environment, public Application ID, Location ID,
    SDK URL, hold endpoint,
    status endpoint, payment endpoint, and Cloudflare Turnstile site key in
    `reservation-config.js`. These identifiers are safe to expose; never put a
    secret key there.

   ```javascript
   window.THE_BARRENS_SQUARE = {
       environment: 'production',
       applicationId: 'sq0idp-...',
       locationId: '...',
       sdkUrl: 'https://web.squarecdn.com/v1/square.js',
       holdApi: 'https://PROJECT_REF.supabase.co/functions/v1/create-reservation-hold',
       statusApi: 'https://PROJECT_REF.supabase.co/functions/v1/reservation-status',
       paymentApi: 'https://PROJECT_REF.supabase.co/functions/v1/process-square-payment',
       managementApi: 'https://PROJECT_REF.supabase.co/functions/v1/reservation-management'
   };
   ```
18. Set `THE_BARRENS_RESERVATION_API` in `reservation-config.js` to:

   ```text
   https://PROJECT_REF.supabase.co/functions/v1/reservations
   ```

   Set `THE_BARRENS_WAITLIST_API` to:

   ```text
   https://PROJECT_REF.supabase.co/functions/v1/join-waitlist
   ```

19. Create the Cloudflare Turnstile widget for `thebarrensmaine.com`, set its
    public site key in `reservation-config.js`, and keep its secret only in
    `TURNSTILE_SECRET_KEY`.
20. Create Vault secrets named `reconciliation_function_url`,
    `reconciliation_function_jwt`, and `reconciliation_secret`, then run
    `configure_reconciliation_cron.sql`. The cron invokes payment, refund, and
    email reconciliation every five minutes.
21. Update the `connect-src` entry in the site root `_headers` file so the
    Content Security Policy allows `https://PROJECT_REF.supabase.co`. Cloudflare
    Pages applies `_headers` and `_redirects` from the deployed site root.

Set `sdkUrl` to `https://web.squarecdn.com/v1/square.js` in production. For
sandbox testing, use `https://sandbox.web.squarecdn.com/v1/square.js`, sandbox
credentials, and `SQUARE_ENVIRONMENT=sandbox`. Do not mix sandbox and
production identifiers. The browser refuses Sandbox configuration on
`thebarrensmaine.com`, and Edge Functions fail closed when
`SQUARE_ENVIRONMENT` is absent or invalid. The SDK is loaded only after a guest
selects a slot.

## Security model

- Card data never touches this site or Supabase. The server first creates a
  ten-minute, database-priced hold. Square tokenises the card in the browser,
  `verifyBuyer` supplies 3DS evidence, and the payment function authorises then
  completes the exact server-priced amount. Only a fresh, HMAC-verified Square
  webhook can transition the reservation to `confirmed`.
- Immediately before contacting Square, the payment function atomically extends
  the inventory hold to a 30-minute payment lease. A late completed payment for
  an expired booking can reclaim inventory only under the wave advisory lock
  and only if the exact slot and wave capacity remain available. Conflicts are
  rejected and written to `app_private.audit_logs` instead of double-booking.
- `reservations.html` is the only page that loads the Square SDK. It is served
  with a strict Content Security Policy from `_headers` that allows exactly the
  Square, Supabase, and Google Fonts origins it needs and forbids framing.
- Browser-facing functions only answer requests from `SITE_URL` (plus any
  `ALLOWED_ORIGINS`). The `Origin` check stops other websites from using the
  endpoints from a browser; it is not a defence against scripted abuse, which is
  why the payment function also rate-limits per hashed IP (10 attempts / 15 min)
  and per hashed email (6 attempts / hour) before any hold is created.
- The hold function rejects client monetary attributes, populated honeypots,
  submissions completed in under two seconds, invalid Turnstile responses, and
  malformed fields before calling the database. Pricing always comes from
  `app_private.pricing_tiers`. Turnstile responses must match the
  `reservation_hold` action and the environment-specific hostname allowlist.
  The database permits only one active unpaid hold per normalized email or
  keyed client-IP hash; raw client IPs are never stored.
- Presale holds require an HS256 invite JWT containing `jti` and `exp`. The
  matching `app_private.private_pass_invites` row is locked and consumed in the
  same transaction as the hold, preventing replay. The $250 presale tier closes
  automatically at June 1, 2027 midnight EDT; the $300 private tier remains.
- Standard car or unspecified-vehicle parties allow five guests. Standard SUV
  and minivan parties allow eight guests. Private parties allow eight guests,
  with no more than five adults.
- Each wave accepts at most four standard reservations on distinct staggered
  arrival slots. A private reservation has exclusive use of its entire wave.
- Berry sales are weighed and billed at the farm stand and are not reservation
  pricing tiers.
- Sold-out waitlist submissions use a separate, single-use Turnstile token and
  are accepted only when current server availability confirms the selected wave
  is unavailable for that pass type. Duplicate email/pass/date/wave signups are
  idempotent. RLS permits `SELECT` and `UPDATE` only to authenticated users whose
  immutable app metadata contains the admin role; the Farm Office also enforces
  its existing server-side admin allowlist before list or CSV access.
- Charges appear on card statements as `SQ *THE BARRENS`.
- Square webhook signatures are verified against the raw request body and exact
  notification URL before any event is processed. Event IDs are deduplicated,
  active claims expire after five minutes, and authentic delayed Square retries
  remain processable. Completed payments must exactly match the reservation
  amount, USD currency, configured location, and a non-HIGH risk level. Full
  refunds cancel reservations and release inventory; partial refunds preserve
  the reservation status. Accepted refunds are persisted immediately and the
  reconciliation worker polls pending refund IDs if a webhook is lost.
- `verify_jwt` is disabled for anonymous guest endpoints and the Square webhook.
  The reservation-management function performs its own high-entropy token or
  authenticated staff authorization. Keep the service role key and Square
  secrets exclusively in Supabase secrets.

## Verifying a deployment

```powershell
# Availability (no customer data). Expect HTTP 200 and a JSON body with "slots".
curl.exe -s -i https://PROJECT_REF.supabase.co/functions/v1/reservations -H "Origin: https://thebarrensmaine.com"

# A foreign browser origin must be refused with HTTP 403.
curl.exe -s -o NUL -w "%{http_code}`n" https://PROJECT_REF.supabase.co/functions/v1/reservations -H "Origin: https://evil.example"

# Payment endpoint must refuse requests without an allowed Origin (403) and
# malformed bodies from an allowed Origin (400).
curl.exe -s -o NUL -w "%{http_code}`n" -X POST https://PROJECT_REF.supabase.co/functions/v1/process-square-payment -H "Content-Type: application/json" -d "{}"
curl.exe -s -o NUL -w "%{http_code}`n" -X POST https://PROJECT_REF.supabase.co/functions/v1/process-square-payment -H "Origin: https://thebarrensmaine.com" -H "Content-Type: application/json" -d "{}"

# Security headers on the payment page.
curl.exe -s -I https://thebarrensmaine.com/reservations | findstr /i "content-security-policy strict-transport x-frame"
```

Then complete one sandbox payment with Square test card `4111 1111 1111 1111`
and confirm the reservation row shows `status = confirmed` and
`payment_status = paid`, and that a `payment.updated` row appears in
`app_private.processed_webhooks`.

## Troubleshooting

- **`No such host is known` / DNS failure for `PROJECT_REF.supabase.co`** -
  the project is paused (free-tier projects pause after a week of inactivity) or
  was deleted. Restore it from the Supabase dashboard; the ref, data, and
  secrets are kept. If you create a new project instead, rerun the SQL steps,
  set the secrets, redeploy the functions, and update the ref in
  `reservation-config.js`, `_headers`, and the Square webhook URL.
- **Browser shows `Origin not allowed`** - `SITE_URL` is missing or does not
  match the page origin exactly (scheme and host, no trailing path). Add preview
  domains through `ALLOWED_ORIGINS`.
- **`Payments are temporarily unavailable`** - the `consume_rate_limit`
  function is missing; run `add_payment_rate_limits.sql`.
- **Card form never appears** - check the browser console for CSP violations
  and make sure `sdkUrl` matches the Square environment in use.

Ambiguous Square responses extend the hold by no more than ten minutes while a
signed webhook or daily reconciliation resolves the outcome. Monitor unresolved
holds with:

```sql
SELECT id, starts_at, customer_email, created_at
FROM app_private.reservations
WHERE status = 'held'
   AND payment_status = 'unpaid'
ORDER BY created_at;
```

The availability function returns active private holds and confirmed reservations in `privateBookedWaves`. The booking calendar uses those wave timestamps to display the gold `PRIVATE PASS BOOKED` flag without exposing customer information.

## Protected admin field-day check-in and wave calendar

The static `/admin` and `/farm-office` routes serve the same protected staff
application. It signs staff in through Supabase Auth. The browser sends the
user's access token to the `admin` Edge Function; the function validates it
with Supabase Auth, then requires either:

- `app_metadata.role = "admin"` (or an `admin` entry in
  `app_metadata.roles`), or
- the authenticated user UUID in the comma-separated `ADMIN_USER_IDS` secret.

Never authorize from editable `user_metadata`, and never place the service-role
key in `admin-config.js`.

1. Create each staff account in Supabase Authentication.
2. Configure the explicit allowlist and Resend:

   ```powershell
   supabase secrets set ADMIN_USER_IDS=AUTH_USER_UUID RESEND_API_KEY=re_... RESEND_FROM_EMAIL="The Barrens <reservations@thebarrensmaine.com>"
   ```

   The Resend sender domain must be verified before guest email can be delivered.
3. Put the project's public anon key in `admin-config.js`. The anon key is a
   public browser identifier; RLS and the protected Edge Function remain the
   security boundaries.
4. Deploy `admin`, publish the site, and open `/admin`.
5. Before production, change `squarePaymentUrlTemplate` in `admin-config.js`
   from the Sandbox dashboard hostname to:

   ```text
   https://app.squareup.com/dashboard/sales/transactions/{payment_id}/by-unit/LOCATION_ID
   ```

   Also set `squareEnvironment: 'production'`. The production admin page hides
   Square links when its configuration still declares Sandbox.

The protected day view includes customer and Square identifiers only after the
admin check. The browser never receives the service-role key. Check-in updates
use an authenticated admin endpoint and a service-role-only RPC; every change
is timestamped and audited. Rescheduling locks both waves in deterministic
order, preserves payment state, writes an audit record, and then sends a Resend
confirmation. If email delivery fails, the move remains committed and the
API/UI explicitly tells staff to contact the guest; the failure is also written
to `app_private.audit_logs`.

The day view may show the optional home ZIP stored with the private reservation.
The authenticated `travel-report.csv` export contains reservation date, home
ZIP, experience, tier type, guest counts, and vehicle type. It excludes names,
emails, reservation identifiers, and payment data. Report totals represent
confirmed bookings, not verified attendance; attendance reporting requires a
separate check-in field.

There is currently no SMS provider or phone field. Any future wrap-up reminder
must be scheduled from the reservation's current arrival time:

```sql
starts_at + interval '2 hours' - interval '15 minutes'
```

Because rescheduling updates `reservations.starts_at`, this calculation follows
the moved reservation rather than a shared wave end.

## Production deployment gate

Configure Cloudflare Pages with:

- Root directory: `The Barrens`
- Build command: `bash ./scripts/build-pages.sh`
- Build output directory: `dist`

The build copies only public static assets. It excludes the Supabase source,
deployment scripts, retired admin route, and duplicate nested site tree.

Deploy the static site root so `_headers`, `_redirects`, `reservations.html`,
`manage-reservation.html`, `farm-office/`, both public configuration files, and
`deployment-version.json` are in the Cloudflare Pages output together. Keep
`RESERVATION_MANAGEMENT_ENABLED` disabled until this deployment passes the
verification command. Then enable it on `square-webhook` so new confirmation
emails can include fragment-based management links without exposing tokens in
request or referrer logs. After deployment, run:

```powershell
.\scripts\verify-production-deployment.ps1
```

The command fails unless `/reservations` and `/farm-office` serve the current pages,
the deployment marker and guest management page are present, Square is
consistently configured for production, both management endpoints are present,
public config files contain no placeholders, and CSP, HSTS, anti-framing,
referrer, permissions, MIME-sniffing, and no-store headers are active. Do not
treat a Pages deployment as successful until this command passes.

## Slot example

The private row and all standard rows in one picking window must share the same `wave_starts_at` value. Times are stored with an explicit Maine offset.

```sql
INSERT INTO app_private.reservation_slots (starts_at, wave_starts_at, experience, is_open)
VALUES
    ('2027-08-02 06:00:00-04', '2027-08-02 06:00:00-04', 'private', true),
    ('2027-08-02 06:00:00-04', '2027-08-02 06:00:00-04', 'standard', true),
    ('2027-08-02 06:10:00-04', '2027-08-02 06:00:00-04', 'standard', true),
    ('2027-08-02 06:20:00-04', '2027-08-02 06:00:00-04', 'standard', true),
    ('2027-08-02 06:30:00-04', '2027-08-02 06:00:00-04', 'standard', true);
```
## Manage My Pass (self-serve transfer, waitlist offer, refunds)

- Migration: `add_self_serve_manage_pass.sql` (applied to production). Lifecycle test: `verify_self_serve_manage_pass.sql` (run after the migration inside a rolled-back transaction; `MANAGE_PASS_VERIFY_OK` means pass).
- Guest page: `/manage?token=` (manage), `/manage?claim=` (recipient claim), `/manage` (lost-link recovery).
- Functions: `reservation-manage-status`, `resend-manage-link`, `initiate-transfer`, `cancel-transfer`, `claim-transfer`, `offer-to-waitlist`, `withdraw-waitlist-offer`. Shared code in `functions/_shared/manage-pass.ts`.
- Rules: transfers close 24h before the wave (`app_private.transfer_cutoff_hours()`); Standard passes keep a 72h self-refund; Private passes are final sale. A waitlist offer refunds the original buyer only after the replacement payment settles (refund worker runs in `square-webhook` and `reconcile-square-payments`; failures become `refund_status = 'manual_review'` with a staff email).
## Waitlist priority queue

When a guest offers a spot (offer-to-waitlist), dvance_waitlist_queue gives the earliest matching waitlist row an exclusive window of min(24h, time until the 24h cutoff). While active, only that email can book the slot and it is hidden from public availability. The recipient gets /manage?waitlist=<token> (book or pass via orfeit-waitlist-claim; status via waitlist-claim-status). Forfeit or expiry advances to the next person; under 12h remaining or an exhausted queue opens the spot first-come. processWaitlistClaims() runs every 5 minutes from econcile-square-payments and from the Square webhook. Verify with erify_waitlist_priority_queue.sql (prepend the migration; expect WAITLIST_QUEUE_VERIFY_OK).
