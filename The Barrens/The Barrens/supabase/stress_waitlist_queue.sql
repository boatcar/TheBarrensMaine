-- Stress test for reserve > release > redeem > refund. Always rolls back;
-- "STRESS_OK" means every scenario passed.
DO $t$
DECLARE
    s app_private.reservation_slots;
    s2 app_private.reservation_slots;
    unit integer;
    a app_private.reservations;
    a2 app_private.reservations;
    b app_private.reservations;
    c1 app_private.waitlist_claims;
    c2 app_private.waitlist_claims;
    day date;
    wt time;
    caught text;
    n integer;
    pub boolean;
    tokA text := repeat('a', 43);
    tokA2 text := repeat('e', 43);
BEGIN
    SELECT unit_amount_cents INTO unit FROM app_private.pricing_tiers
    WHERE tier_type = 'standard' AND is_active;

    SELECT slot.* INTO s FROM app_private.reservation_slots slot
    WHERE slot.experience = 'standard' AND slot.is_open
      AND slot.starts_at > now() + interval '5 days'
      AND NOT EXISTS (SELECT 1 FROM app_private.reservations r
          JOIN app_private.reservation_slots rs ON rs.id = r.slot_id
          WHERE rs.wave_starts_at = slot.wave_starts_at
            AND r.status IN ('held','confirmed','offered_to_waitlist'))
    ORDER BY slot.starts_at LIMIT 1;
    day := (s.wave_starts_at AT TIME ZONE 'America/New_York')::date;
    wt := (s.wave_starts_at AT TIME ZONE 'America/New_York')::time;

    -- Waitlist: offerer's own email, a wrong-wave row, a duplicate email,
    -- an any-wave row, and a right-wave row, in join order.
    INSERT INTO public.waitlist (name, email, pass_type, target_date, wave_time, created_at) VALUES
      ('Self',  'alice@example.com', 'standard', day, wt, now() - interval '9 hours'),
      ('Wrong', 'wrong@example.com', 'standard', day, wt + interval '3 hours', now() - interval '8 hours'),
      ('W1',    'w1@example.com',    'standard', day, wt, now() - interval '7 hours'),
      ('W1dup', 'w1@example.com',    'standard', day, wt + interval '3 hours', now() - interval '6 hours'),
      ('W2',    'w2@example.com',    'standard', day, wt, now() - interval '5 hours');

    INSERT INTO app_private.reservations (slot_id, starts_at, experience, tier_type,
        customer_name, customer_email, adult_count, child_count, vehicle_type,
        status, payment_status, total_cents, square_payment_id)
    VALUES (s.id, s.starts_at, s.experience, 'standard', 'Alice', 'alice@example.com',
        1, 0, 'car', 'confirmed', 'paid', unit, 'PAY-A') RETURNING * INTO a;
    PERFORM app_private.set_reservation_manage_token(a.id, tokA);
    PERFORM app_private.offer_spot_to_waitlist(tokA);
    PERFORM app_private.advance_waitlist_queue(a.id);

    SELECT * INTO c1 FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    IF c1.email <> 'w1@example.com' THEN
        RAISE EXCEPTION 'S1 expected w1 (skip self/wrong wave), got %', c1.email;
    END IF;

    -- S2: advancing again while a claim is live must not create a second one.
    PERFORM app_private.advance_waitlist_queue(a.id);
    SELECT count(*) INTO n FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    IF n <> 1 THEN RAISE EXCEPTION 'S2 duplicate active claims: %', n; END IF;

    -- S3: forfeit twice, bad token, garbage token.
    IF app_private.forfeit_waitlist_claim(gen_random_uuid()::text) THEN
        RAISE EXCEPTION 'S3 random token forfeited something';
    END IF;
    IF app_private.forfeit_waitlist_claim('garbage') THEN
        RAISE EXCEPTION 'S3 garbage token forfeited something';
    END IF;
    IF NOT app_private.forfeit_waitlist_claim(c1.token::text) THEN
        RAISE EXCEPTION 'S3 first forfeit failed';
    END IF;
    IF app_private.forfeit_waitlist_claim(c1.token::text) THEN
        RAISE EXCEPTION 'S3 double forfeit succeeded';
    END IF;
    SELECT * INTO c2 FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    -- W1dup is the same email as W1 and must be skipped: next is W2.
    IF c2.email <> 'w2@example.com' THEN
        RAISE EXCEPTION 'S3 duplicate email not skipped, got %', c2.email;
    END IF;

    -- S4: forfeiting person cannot book; claimant can; a stranger cannot.
    caught := NULL;
    BEGIN
        PERFORM app_private.create_reservation_hold(s.id,'standard','X','w1@example.com',1,0,'car');
    EXCEPTION WHEN OTHERS THEN caught := SQLERRM; END;
    IF caught IS DISTINCT FROM 'SLOT_UNAVAILABLE' THEN
        RAISE EXCEPTION 'S4 forfeited user booked: %', caught;
    END IF;

    -- S5: Offerer withdraws while a claim is live, then re-offers. The old
    -- claim must not linger and lock or hide the re-offered spot wrongly.
    PERFORM app_private.withdraw_waitlist_offer(tokA);
    IF EXISTS (SELECT 1 FROM app_private.waitlist_claims
               WHERE offer_reservation_id = a.id AND status = 'active') THEN
        RAISE EXCEPTION 'S5 stale active claim after withdraw';
    END IF;
    -- Same transaction shares one now(); age earlier claims so the re-offer is newer.
    UPDATE app_private.waitlist_claims SET created_at = created_at - interval '1 hour';
    PERFORM app_private.offer_spot_to_waitlist(tokA);
    PERFORM app_private.advance_waitlist_queue(a.id);
    SELECT * INTO c1 FROM app_private.waitlist_claims
    WHERE offer_reservation_id = a.id AND status = 'active';
    IF c1.email IS DISTINCT FROM 'w1@example.com' THEN
        RAISE EXCEPTION 'S5 re-offer should restart the queue with w1, got %', c1.email;
    END IF;

    -- S6: claimant holds, a second claimant hold on same spot is rejected,
    -- the offerer cannot withdraw during checkout.
    b := app_private.create_reservation_hold(s.id,'standard','W One','w1@example.com',1,0,'car');
    caught := NULL;
    BEGIN
        PERFORM app_private.create_reservation_hold(s.id,'standard','W One Again','w1@example.com',1,0,'car');
    EXCEPTION WHEN OTHERS THEN caught := SQLERRM; END;
    IF caught IS NULL THEN RAISE EXCEPTION 'S6 double hold on one offered spot allowed'; END IF;
    caught := NULL;
    BEGIN PERFORM app_private.withdraw_waitlist_offer(tokA);
    EXCEPTION WHEN OTHERS THEN caught := SQLERRM; END;
    IF caught IS DISTINCT FROM 'REPLACEMENT_IN_CHECKOUT' THEN
        RAISE EXCEPTION 'S6 withdraw allowed during checkout: %', caught;
    END IF;
    -- A hold in progress must keep the queue from advancing and the window from lapsing mid-checkout.
    UPDATE app_private.waitlist_claims SET expires_at = now() - interval '1 minute' WHERE id = c1.id;
    PERFORM app_private.advance_all_waitlist_queues();
    IF EXISTS (SELECT 1 FROM app_private.waitlist_claims
               WHERE offer_reservation_id = a.id AND status = 'active' AND email <> 'w1@example.com') THEN
        RAISE EXCEPTION 'S6 queue advanced during live checkout';
    END IF;

    -- S7: payment settles; swap + refund queued; capacity unchanged.
    IF NOT app_private.reconcile_square_payment(b.id,'PAY-B','COMPLETED',unit,'USD','L','L','LOW',0,NULL,now()) THEN
        RAISE EXCEPTION 'S7 payment reconcile failed';
    END IF;
    SELECT * INTO a FROM app_private.reservations WHERE id = a.id;
    IF a.status <> 'relinquished_refunded' OR a.refund_status <> 'pending' THEN
        RAISE EXCEPTION 'S7 swap wrong: % %', a.status, a.refund_status;
    END IF;
    SELECT count(*) INTO n FROM app_private.reservations
    WHERE slot_id = s.id AND status IN ('confirmed','held','offered_to_waitlist');
    IF n <> 1 THEN RAISE EXCEPTION 'S7 capacity changed: % live rows', n; END IF;
    IF EXISTS (SELECT 1 FROM app_private.waitlist_claims
               WHERE offer_reservation_id = a.id AND status = 'active') THEN
        RAISE EXCEPTION 'S7 claim still active after swap';
    END IF;
    PERFORM app_private.advance_all_waitlist_queues();
    -- A refund may be processed only once even if the worker runs twice.
    PERFORM app_private.reconcile_square_refund('PAY-A','REF-A','COMPLETED',unit,now());
    PERFORM app_private.reconcile_square_refund('PAY-A','REF-A','COMPLETED',unit,now());
    SELECT * INTO a FROM app_private.reservations WHERE id = a.id;
    IF a.refund_status <> 'completed' THEN RAISE EXCEPTION 'S7 refund state %', a.refund_status; END IF;

    -- S8: short-notice wave (<12h to the cutoff) opens first-come, no claim.
    SELECT slot.* INTO s2 FROM app_private.reservation_slots slot
    WHERE slot.experience = 'standard' AND slot.is_open AND slot.id <> s.id
      AND slot.starts_at > now() + interval '5 days'
      AND NOT EXISTS (SELECT 1 FROM app_private.reservations r
          JOIN app_private.reservation_slots rs ON rs.id = r.slot_id
          WHERE rs.wave_starts_at = slot.wave_starts_at
            AND r.status IN ('held','confirmed','offered_to_waitlist'))
    ORDER BY slot.starts_at DESC LIMIT 1;
    INSERT INTO app_private.reservations (slot_id, starts_at, experience, tier_type,
        customer_name, customer_email, adult_count, child_count, vehicle_type,
        status, payment_status, total_cents, square_payment_id)
    VALUES (s2.id, s2.starts_at, s2.experience, 'standard', 'Zed', 'zed@example.com',
        1, 0, 'car', 'confirmed', 'paid', unit, 'PAY-Z') RETURNING * INTO a2;
    PERFORM app_private.set_reservation_manage_token(a2.id, tokA2);
    INSERT INTO public.waitlist (name, email, pass_type, target_date, wave_time)
    VALUES ('Late', 'late@example.com', 'standard',
        (s2.wave_starts_at AT TIME ZONE 'America/New_York')::date,
        (s2.wave_starts_at AT TIME ZONE 'America/New_York')::time);
    PERFORM app_private.offer_spot_to_waitlist(tokA2);
    -- Pretend the wave is 30h away (cutoff in 6h < 12h minimum window).
    WITH moved AS (
        UPDATE app_private.reservation_slots
        SET starts_at = now() + interval '30 hours', wave_starts_at = now() + interval '30 hours'
        WHERE id = s2.id RETURNING id
    )
    UPDATE app_private.reservations SET starts_at = now() + interval '30 hours'
    WHERE id = a2.id;
    IF app_private.advance_waitlist_queue(a2.id) IS NOT NULL THEN
        RAISE EXCEPTION 'S8 short-notice wave still created an exclusive claim';
    END IF;
    SELECT bool_or((e->>'released')::boolean AND (e->>'id')::uuid = s2.id) INTO pub
    FROM jsonb_array_elements(app_private.get_availability()->'slots') e;
    IF NOT COALESCE(pub, false) THEN
        RAISE EXCEPTION 'S8 short-notice spot should be public first-come';
    END IF;

    RAISE EXCEPTION 'STRESS_OK';
END;
$t$;
