-- Verifies the ordered waitlist queue inside a transaction that always rolls
-- back. "WAITLIST_QUEUE_VERIFY_OK" means every assertion passed. Requires
-- add_self_serve_manage_pass.sql and add_waitlist_priority_queue.sql.
DO $verify$
DECLARE
    s app_private.reservation_slots;
    unit integer;
    a app_private.reservations;
    b app_private.reservations;
    tok_a text := repeat('a', 43);
    day date;
    claim1 app_private.waitlist_claims;
    claim2 app_private.waitlist_claims;
    claim3 app_private.waitlist_claims;
    caught boolean;
    released boolean;
BEGIN
    SELECT unit_amount_cents INTO unit
    FROM app_private.pricing_tiers WHERE tier_type = 'standard' AND is_active;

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
    ORDER BY slot.starts_at LIMIT 1;
    IF s.id IS NULL THEN RAISE EXCEPTION 'no free standard slot to test'; END IF;
    day := (s.wave_starts_at AT TIME ZONE 'America/New_York')::date;

    INSERT INTO public.waitlist (name, email, pass_type, target_date, wave_time, created_at)
    VALUES
      ('W1', 'w1@example.com', 'standard', day, (s.wave_starts_at AT TIME ZONE 'America/New_York')::time, now() - interval '3 hours'),
      ('W2', 'w2@example.com', 'standard', day, (s.wave_starts_at AT TIME ZONE 'America/New_York')::time, now() - interval '2 hours'),
      ('W3', 'w3@example.com', 'standard', day, (s.wave_starts_at AT TIME ZONE 'America/New_York')::time, now() - interval '1 hour');

    INSERT INTO app_private.reservations (
        slot_id, starts_at, experience, tier_type, customer_name,
        customer_email, adult_count, child_count, vehicle_type, status,
        payment_status, total_cents, square_payment_id
    ) VALUES (
        s.id, s.starts_at, s.experience, 'standard', 'Alice Tester',
        'alice@example.com', 1, 0, 'car', 'confirmed', 'paid', unit, 'TEST-PAY-A'
    ) RETURNING * INTO a;
    PERFORM app_private.set_reservation_manage_token(a.id, tok_a);
    PERFORM app_private.offer_spot_to_waitlist(tok_a);
    PERFORM app_private.advance_waitlist_queue(a.id);

    SELECT * INTO claim1 FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    IF claim1.email <> 'w1@example.com' THEN
        RAISE EXCEPTION 'first claim should be w1, got %', claim1.email;
    END IF;
    IF claim1.expires_at > now() + interval '24 hours 1 minute' THEN
        RAISE EXCEPTION 'window longer than 24h';
    END IF;

    SELECT bool_or((e->>'released')::boolean AND (e->>'id')::uuid = s.id)
    INTO released
    FROM jsonb_array_elements(app_private.get_availability()->'slots') AS e;
    IF COALESCE(released, false) THEN
        RAISE EXCEPTION 'locked slot must not be public';
    END IF;

    caught := false;
    BEGIN
        PERFORM app_private.create_reservation_hold(
            s.id, 'standard', 'Rando', 'rando@example.com', 1, 0, 'car');
    EXCEPTION WHEN OTHERS THEN
        caught := SQLERRM = 'SLOT_UNAVAILABLE';
    END;
    IF NOT caught THEN RAISE EXCEPTION 'non-claimant booked a locked slot'; END IF;

    IF NOT (app_private.get_waitlist_claim(claim1.token::text)->>'active')::boolean THEN
        RAISE EXCEPTION 'claim status should be active';
    END IF;
    IF app_private.get_waitlist_claim('not-a-uuid') IS NOT NULL THEN
        RAISE EXCEPTION 'bad token should return null';
    END IF;

    -- w1 forfeits, w2 is next immediately.
    IF NOT app_private.forfeit_waitlist_claim(claim1.token::text) THEN
        RAISE EXCEPTION 'forfeit failed';
    END IF;
    SELECT * INTO claim2 FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    IF claim2.email <> 'w2@example.com' THEN
        RAISE EXCEPTION 'second claim should be w2, got %', claim2.email;
    END IF;

    -- w2 lapses after 24h, the worker advances to w3.
    UPDATE app_private.waitlist_claims
    SET expires_at = now() - interval '1 minute' WHERE id = claim2.id;
    IF app_private.advance_all_waitlist_queues() < 1 THEN
        RAISE EXCEPTION 'worker did not advance';
    END IF;
    SELECT * INTO claim3 FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    IF claim3.email <> 'w3@example.com' THEN
        RAISE EXCEPTION 'third claim should be w3, got %', claim3.email;
    END IF;
    IF (SELECT status FROM app_private.waitlist_claims WHERE id = claim2.id) <> 'expired' THEN
        RAISE EXCEPTION 'w2 should be expired';
    END IF;

    -- The notified person can book during their window.
    b := app_private.create_reservation_hold(
        s.id, 'standard', 'W Three', 'W3@example.com', 1, 0, 'car');
    IF b.replaces_reservation_id IS DISTINCT FROM a.id THEN
        RAISE EXCEPTION 'claimant hold not linked to offer';
    END IF;
    -- Expire the hold and the window: queue exhausted, so spot opens to all.
    UPDATE app_private.reservations SET hold_expires_at = now() - interval '1 minute'
    WHERE id = b.id;
    UPDATE app_private.waitlist_claims
    SET expires_at = now() - interval '1 minute' WHERE id = claim3.id;
    PERFORM app_private.advance_all_waitlist_queues();
    IF EXISTS (SELECT 1 FROM app_private.waitlist_claims
               WHERE offer_reservation_id = a.id AND status = 'active') THEN
        RAISE EXCEPTION 'queue should be exhausted';
    END IF;
    b := app_private.create_reservation_hold(
        s.id, 'standard', 'Rando', 'rando@example.com', 1, 0, 'car');
    IF b.id IS NULL THEN RAISE EXCEPTION 'open spot not bookable'; END IF;

    RAISE EXCEPTION 'WAITLIST_QUEUE_VERIFY_OK';
END;
$verify$;
