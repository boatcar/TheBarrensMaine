-- Run after add_reservation_check_in.sql. All test rows roll back.

BEGIN;

DO $$
DECLARE
    test_slot_id uuid;
    test_reservation_id uuid;
    test_actor_id uuid := gen_random_uuid();
    result jsonb;
BEGIN
    INSERT INTO app_private.reservation_slots (
        starts_at,
        wave_starts_at,
        experience,
        is_open
    ) VALUES (
        '2099-12-07 09:00:00-05',
        '2099-12-07 09:00:00-05',
        'standard',
        true
    )
    RETURNING id INTO test_slot_id;

    INSERT INTO app_private.reservations (
        slot_id,
        starts_at,
        experience,
        tier_type,
        customer_name,
        customer_email,
        adult_count,
        child_count,
        vehicle_type,
        status,
        payment_status,
        total_cents,
        hold_expires_at
    ) VALUES (
        test_slot_id,
        '2099-12-07 09:00:00-05',
        'standard',
        'standard',
        'Check In Test',
        'check-in@example.com',
        1,
        1,
        'car',
        'confirmed',
        'paid',
        1500,
        NULL
    )
    RETURNING id INTO test_reservation_id;

    result := public.set_reservation_check_in(
        test_reservation_id,
        true,
        test_actor_id
    );
    IF result->>'reservation_id' <> test_reservation_id::text
       OR result->>'checked_in_at' IS NULL
       OR NOT EXISTS (
           SELECT 1
           FROM public.get_admin_check_in_states('2099-12-07')
           WHERE reservation_id = test_reservation_id
             AND checked_in_at IS NOT NULL
       ) THEN
        RAISE EXCEPTION 'TEST_FAILED: reservation was not checked in';
    END IF;

    result := public.set_reservation_check_in(
        test_reservation_id,
        false,
        test_actor_id
    );
    IF result->>'checked_in_at' IS NOT NULL
       OR EXISTS (
           SELECT 1
           FROM app_private.reservations
           WHERE id = test_reservation_id
             AND checked_in_at IS NOT NULL
       ) THEN
        RAISE EXCEPTION 'TEST_FAILED: check-in reversal failed';
    END IF;

    IF has_function_privilege(
        'anon',
        'public.set_reservation_check_in(uuid,boolean,uuid)',
        'EXECUTE'
    ) OR has_function_privilege(
        'authenticated',
        'public.set_reservation_check_in(uuid,boolean,uuid)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: check-in RPC is publicly executable';
    END IF;

    RAISE NOTICE 'PASS: reservation check-in checks succeeded';
END;
$$;

ROLLBACK;
