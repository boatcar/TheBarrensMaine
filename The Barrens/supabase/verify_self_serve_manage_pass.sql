-- Verifies the Manage My Pass lifecycle inside a transaction that always
-- rolls back (it ends by raising an exception). A message beginning
-- "MANAGE_PASS_VERIFY_OK" means every assertion passed.
-- Requires add_self_serve_manage_pass.sql to be applied first, or prepend it
-- (without its COMMIT) when dry-running.
DO $verify$
DECLARE
    s app_private.reservation_slots;
    unit integer;
    a app_private.reservations;
    b app_private.reservations;
    tok_a text := repeat('a', 43);
    tok_b text := repeat('b', 43);
    claim text := repeat('c', 43);
    j jsonb;
    ok boolean;
    caught boolean;
BEGIN
    SELECT unit_amount_cents INTO unit
    FROM app_private.pricing_tiers
    WHERE tier_type = 'standard' AND is_active;

    SELECT slot.* INTO s
    FROM app_private.reservation_slots AS slot
    WHERE slot.experience = 'standard' AND slot.is_open
      AND slot.starts_at > now() + interval '5 days'
      AND NOT EXISTS (
          SELECT 1
          FROM app_private.reservations AS r
          JOIN app_private.reservation_slots AS rs ON rs.id = r.slot_id
          WHERE rs.wave_starts_at = slot.wave_starts_at
            AND r.status IN ('held', 'confirmed', 'offered_to_waitlist')
      )
    ORDER BY slot.starts_at
    LIMIT 1;
    IF s.id IS NULL THEN RAISE EXCEPTION 'no free standard slot to test'; END IF;

    INSERT INTO app_private.reservations (
        slot_id, starts_at, experience, tier_type, customer_name,
        customer_email, adult_count, child_count, vehicle_type, status,
        payment_status, total_cents, square_payment_id
    ) VALUES (
        s.id, s.starts_at, s.experience, 'standard', 'Alice Tester',
        'alice@example.com', 1, 0, 'car', 'confirmed', 'paid', unit,
        'TEST-PAY-A'
    ) RETURNING * INTO a;
    ok := app_private.set_reservation_manage_token(a.id, tok_a);
    IF NOT ok THEN RAISE EXCEPTION 'set token failed'; END IF;

    j := app_private.get_manage_status(tok_a);
    IF NOT (j->>'can_offer')::boolean OR NOT (j->>'can_transfer')::boolean
       OR (j ? 'email') THEN
        RAISE EXCEPTION 'status flags wrong: %', j;
    END IF;

    PERFORM app_private.offer_spot_to_waitlist(tok_a);
    -- Offering must not let a second buyer exceed capacity on other slots.
    IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(app_private.get_availability()->'slots') AS e
        WHERE (e->>'id')::uuid = s.id AND (e->>'released')::boolean
    ) THEN
        RAISE EXCEPTION 'offered slot not released in availability';
    END IF;

    b := app_private.create_reservation_hold(
        s.id, 'standard', 'Bob Buyer', 'bob@example.com', 1, 0, 'car'
    );
    IF b.replaces_reservation_id IS DISTINCT FROM a.id THEN
        RAISE EXCEPTION 'hold does not reference offered reservation';
    END IF;

    caught := false;
    BEGIN
        PERFORM app_private.withdraw_waitlist_offer(tok_a);
    EXCEPTION WHEN OTHERS THEN
        caught := SQLERRM = 'REPLACEMENT_IN_CHECKOUT';
    END;
    IF NOT caught THEN RAISE EXCEPTION 'withdraw should be blocked'; END IF;

    ok := app_private.reconcile_square_payment(
        b.id, 'TEST-PAY-B', 'COMPLETED', unit, 'USD', 'L1', 'L1', 'LOW', 0,
        NULL, now()
    );
    IF NOT ok THEN RAISE EXCEPTION 'payment reconcile failed'; END IF;

    SELECT * INTO a FROM app_private.reservations WHERE id = a.id;
    SELECT * INTO b FROM app_private.reservations WHERE id = b.id;
    IF a.status <> 'relinquished_refunded' OR a.refund_status <> 'pending'
       OR a.replacement_reservation_id <> b.id OR b.status <> 'confirmed' THEN
        RAISE EXCEPTION 'swap wrong: A=% % B=%', a.status, a.refund_status,
            b.status;
    END IF;
    IF NOT (app_private.get_pending_relinquish_refunds()
            @> jsonb_build_array(jsonb_build_object('reservation_id', a.id))
            OR jsonb_array_length(app_private.get_pending_relinquish_refunds()) > 0) THEN
        RAISE EXCEPTION 'refund queue empty';
    END IF;

    PERFORM app_private.reconcile_square_refund(
        'TEST-PAY-A', 'TEST-REFUND-A', 'COMPLETED', unit, now()
    );
    SELECT * INTO a FROM app_private.reservations WHERE id = a.id;
    IF a.status <> 'relinquished_refunded' OR a.refund_status <> 'completed'
       OR a.payment_status <> 'refunded' THEN
        RAISE EXCEPTION 'refund state wrong: % % %', a.status, a.refund_status,
            a.payment_status;
    END IF;

    -- Transfer & claim on Buyer B.
    ok := app_private.set_reservation_manage_token(b.id, tok_b);
    j := app_private.begin_reservation_transfer(tok_b);
    ok := app_private.store_transfer_claim_token(b.id, claim);
    IF NOT ok THEN RAISE EXCEPTION 'store claim failed'; END IF;
    j := app_private.get_manage_status(NULL, claim);
    IF j->>'mode' <> 'claim' OR NOT (j->>'can_claim')::boolean THEN
        RAISE EXCEPTION 'claim status wrong: %', j;
    END IF;
    PERFORM app_private.complete_reservation_transfer(
        claim, 'Carol Claimant', 'Carol@Example.com', '207-555-0100'
    );
    SELECT * INTO b FROM app_private.reservations WHERE id = b.id;
    IF b.customer_email <> 'carol@example.com'
       OR b.original_buyer_email <> 'bob@example.com'
       OR b.transfer_status <> 'completed'
       OR b.manage_token_hash IS NOT NULL
       OR b.claim_token_hash IS NOT NULL THEN
        RAISE EXCEPTION 'transfer state wrong';
    END IF;
    IF app_private.set_reservation_manage_token(b.id, repeat('d', 43)) THEN
        RAISE EXCEPTION 'transferred reservation must not get a new link';
    END IF;

    RAISE EXCEPTION 'MANAGE_PASS_VERIFY_OK';
END;
$verify$;
