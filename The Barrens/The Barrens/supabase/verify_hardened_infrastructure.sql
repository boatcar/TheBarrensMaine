-- Run after harden_reservation_infrastructure.sql.
-- All test rows are rolled back.

BEGIN;

DO $$
DECLARE
    standard_slot_id uuid;
    second_standard_slot_id uuid;
    third_standard_slot_id uuid;
    fourth_standard_slot_id uuid;
    fifth_standard_slot_id uuid;
    private_slot_id uuid;
    second_private_slot_id uuid;
    third_private_slot_id uuid;
    standard_hold record;
    private_hold record;
    result boolean;
    claim_result text;
BEGIN
    IF to_regclass('public.reservations') IS NOT NULL
       OR to_regclass('public.reservation_slots') IS NOT NULL THEN
        RAISE EXCEPTION 'TEST_FAILED: internal tables remain in public';
    END IF;

    INSERT INTO app_private.reservation_slots (
        starts_at,
        wave_starts_at,
        experience,
        is_open
    ) VALUES
        ('2099-08-03 09:00:00-04', '2099-08-03 09:00:00-04', 'private', true),
        ('2099-08-03 09:00:00-04', '2099-08-03 09:00:00-04', 'standard', true),
        ('2099-08-03 09:10:00-04', '2099-08-03 09:00:00-04', 'standard', true),
        ('2099-08-03 09:20:00-04', '2099-08-03 09:00:00-04', 'standard', true),
        ('2099-08-03 09:30:00-04', '2099-08-03 09:00:00-04', 'standard', true),
        ('2099-08-03 09:40:00-04', '2099-08-03 09:00:00-04', 'standard', true),
        ('2099-08-03 12:00:00-04', '2099-08-03 12:00:00-04', 'private', true),
        ('2099-08-03 15:00:00-04', '2099-08-03 15:00:00-04', 'private', true)
    ON CONFLICT (starts_at, experience) DO UPDATE SET is_open = true;

    SELECT id INTO private_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 09:00:00-04'
      AND experience = 'private';

    SELECT id INTO standard_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 09:00:00-04'
      AND experience = 'standard';

    SELECT id INTO second_standard_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 09:10:00-04'
      AND experience = 'standard';

    SELECT id INTO third_standard_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 09:20:00-04'
      AND experience = 'standard';

    SELECT id INTO fourth_standard_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 09:30:00-04'
      AND experience = 'standard';

    SELECT id INTO fifth_standard_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 09:40:00-04'
      AND experience = 'standard';

    SELECT id INTO second_private_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 12:00:00-04'
      AND experience = 'private';

    SELECT id INTO third_private_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-03 15:00:00-04'
      AND experience = 'private';

    SELECT * INTO standard_hold
    FROM public.create_reservation_hold(
        standard_slot_id,
        'standard',
        'Standard Test',
        'standard@example.com',
        2,
        1,
        'car',
        NULL,
        NULL
    );

    IF standard_hold.total_cents <> 3000
       OR standard_hold.hold_expires_at < now() + interval '9 minutes 50 seconds'
       OR standard_hold.hold_expires_at > now() + interval '10 minutes 10 seconds' THEN
        RAISE EXCEPTION 'TEST_FAILED: server price or ten-minute TTL is incorrect';
    END IF;

    BEGIN
        PERFORM public.create_reservation_hold(
            private_slot_id,
            'private_standard',
            'Conflicting Private',
            'private-conflict@example.com',
            2,
            0,
            'car',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'TEST_FAILED: private hold overlapped standard inventory';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.create_reservation_hold(
            second_standard_slot_id,
            'standard',
            'Oversized Car',
            'oversized-car@example.com',
            4,
            2,
            'car',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'TEST_FAILED: oversized car party was accepted';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'INVALID_PARTY_SIZE' THEN RAISE; END IF;
    END;

    PERFORM public.create_reservation_hold(
        second_standard_slot_id,
        'standard',
        'SUV Test',
        'suv@example.com',
        4,
        4,
        'suv',
        NULL,
        NULL
    );
    PERFORM public.create_reservation_hold(
        third_standard_slot_id,
        'standard',
        'Third Standard',
        'third-standard@example.com',
        1,
        0,
        'car',
        NULL,
        NULL
    );
    PERFORM public.create_reservation_hold(
        fourth_standard_slot_id,
        'standard',
        'Fourth Standard',
        'fourth-standard@example.com',
        1,
        0,
        'car',
        NULL,
        NULL
    );

    BEGIN
        PERFORM public.create_reservation_hold(
            fifth_standard_slot_id,
            'standard',
            'Wave Overflow',
            'wave-overflow@example.com',
            1,
            0,
            'car',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'TEST_FAILED: fifth standard wave hold was accepted';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN RAISE; END IF;
    END;

    BEGIN
        PERFORM public.create_reservation_hold(
            second_private_slot_id,
            'private_standard',
            'Oversized Private',
            'oversized-private@example.com',
            6,
            0,
            'minivan',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'TEST_FAILED: private party with six adults was accepted';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'INVALID_PARTY_SIZE' THEN RAISE; END IF;
    END;

    INSERT INTO app_private.private_pass_invites (
        jti,
        email,
        expires_at
    ) VALUES (
        'verify-presale-jti',
        ' PRESALE@EXAMPLE.COM ',
        now() + interval '1 hour'
    );

    SELECT * INTO private_hold
    FROM public.create_reservation_hold(
        third_private_slot_id,
        'private_presale',
        'Presale Test',
        'presale@example.com',
        5,
        3,
        'minivan',
        'verify-presale-jti',
        'presale@example.com'
    );

    IF private_hold.total_cents <> 25000 THEN
        RAISE EXCEPTION 'TEST_FAILED: presale price was not read from pricing_tiers';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM app_private.private_pass_invites
        WHERE jti = 'verify-presale-jti'
          AND consumed_at IS NOT NULL
          AND reservation_id = private_hold.id
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: presale invite was not atomically consumed';
    END IF;

    BEGIN
        PERFORM public.create_reservation_hold(
            second_private_slot_id,
            'private_presale',
            'Replay Test',
            'presale@example.com',
            1,
            0,
            'minivan',
            'verify-presale-jti',
            'presale@example.com'
        );
        RAISE EXCEPTION 'TEST_FAILED: consumed invite was replayed';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'INVALID_OR_USED_INVITE' THEN RAISE; END IF;
    END;

    SELECT public.reconcile_square_payment(
        standard_hold.id,
        'square-payment-test',
        'COMPLETED',
        1,
        'USD',
        'TEST_LOCATION',
        'TEST_LOCATION',
        'NORMAL',
        0,
        NULL,
        now()
    ) INTO result;
    IF result THEN
        RAISE EXCEPTION 'TEST_FAILED: underpaid webhook was accepted';
    END IF;

    SELECT public.reconcile_square_payment(
        standard_hold.id,
        'square-payment-test',
        'COMPLETED',
        3000,
        NULL,
        'TEST_LOCATION',
        'TEST_LOCATION',
        'NORMAL',
        0,
        NULL,
        now() + interval '500 milliseconds'
    ) INTO result;
    IF result THEN
        RAISE EXCEPTION 'TEST_FAILED: NULL currency bypassed payment integrity';
    END IF;

    SELECT public.reconcile_square_payment(
        standard_hold.id,
        'square-payment-test',
        'COMPLETED',
        3000,
        'USD',
        'TEST_LOCATION',
        'TEST_LOCATION',
        'NORMAL',
        100,
        'https://square.example/receipt',
        now() + interval '1 second'
    ) INTO result;
    IF NOT result OR NOT EXISTS (
        SELECT 1
        FROM app_private.reservations
        WHERE id = standard_hold.id
          AND status = 'confirmed'
          AND payment_status = 'paid'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: exact completed payment was not confirmed';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM app_private.foundation_ledger
        WHERE reservation_id = standard_hold.id
          AND net_proceeds_cents = 2900
          AND allocation_cents IS NULL
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: accounting ledger values are incorrect';
    END IF;

    SELECT public.reconcile_square_refund(
        'square-payment-test',
        'square-refund-partial-test',
        'COMPLETED',
        1000,
        now() + interval '2 seconds'
    ) INTO result;
    IF NOT result OR NOT EXISTS (
        SELECT 1
        FROM app_private.reservations
        WHERE id = standard_hold.id
          AND status = 'confirmed'
          AND payment_status = 'partially_refunded'
    ) OR NOT EXISTS (
        SELECT 1
        FROM app_private.foundation_ledger
        WHERE reservation_id = standard_hold.id
          AND square_object_id = 'square-refund-partial-test'
          AND net_proceeds_cents = -1000
          AND allocation_cents IS NULL
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: partial refund handling is incorrect';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM app_private.pricing_tiers
        WHERE tier_type IN ('fresh_berries', 'frozen_berries')
    ) OR NOT EXISTS (
        SELECT 1
        FROM app_private.pricing_tiers
        WHERE tier_type = 'private_presale'
          AND unit_amount_cents = 25000
          AND expires_at = '2027-06-01T00:00:00-04:00'::timestamptz
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: reservation pricing tiers are incorrect';
    END IF;

    SELECT public.claim_square_webhook_event(
        'stale-event',
        'payment.updated',
        'square-payment-test',
        now() - interval '6 minutes',
        gen_random_uuid()
    ) INTO claim_result;
    IF claim_result <> 'stale' THEN
        RAISE EXCEPTION 'TEST_FAILED: stale webhook was not rejected';
    END IF;

    RAISE NOTICE 'PASS: hardened reservation infrastructure checks succeeded';
END;
$$;

ROLLBACK;
