-- Run after add_admin_rescheduling.sql. All test rows are rolled back.

BEGIN;

DO $$
DECLARE
    old_slot_id uuid;
    new_slot_id uuid;
    full_wave_slot_id uuid;
    private_wave_slot_id uuid;
    reservation_id uuid;
    cancelled_reservation_id uuid;
    moved record;
    day_view jsonb;
    open_slots jsonb;
    index integer;
BEGIN
    INSERT INTO app_private.reservation_slots (
        starts_at,
        wave_starts_at,
        experience,
        is_open
    ) VALUES
        (
            '2099-08-10 09:00:00-04',
            '2099-08-10 09:00:00-04',
            'standard',
            true
        ),
        (
            '2099-08-11 11:10:00-04',
            '2099-08-11 11:00:00-04',
            'standard',
            true
        ),
        (
            '2099-08-12 13:40:00-04',
            '2099-08-12 13:00:00-04',
            'standard',
            true
        ),
        (
            '2099-08-13 15:00:00-04',
            '2099-08-13 15:00:00-04',
            'private',
            true
        );

    SELECT id INTO old_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-10 09:00:00-04'
      AND experience = 'standard';

    SELECT id INTO new_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-11 11:10:00-04'
      AND experience = 'standard';

    SELECT id INTO full_wave_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-12 13:40:00-04'
      AND experience = 'standard';

    SELECT id INTO private_wave_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-13 15:00:00-04'
      AND experience = 'private';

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
        hold_expires_at,
        square_payment_id
    ) VALUES (
        old_slot_id,
        '2099-08-10 09:00:00-04',
        'standard',
        'standard',
        'Rainout Guest',
        'rainout@example.com',
        1,
        2,
        'car',
        'confirmed',
        'partially_refunded',
        1500,
        NULL,
        'admin-reschedule-payment'
    )
    RETURNING id INTO reservation_id;

    SELECT * INTO moved
    FROM public.reschedule_reservation(
        reservation_id,
        new_slot_id,
        gen_random_uuid(),
        'weather_reschedule'
    );

    IF moved.slot_id <> new_slot_id
       OR moved.starts_at <> '2099-08-11 11:10:00-04'::timestamptz
       OR moved.status <> 'confirmed'
       OR moved.payment_status <> 'partially_refunded'
       OR moved.wave_starts_at <> '2099-08-11 11:00:00-04'::timestamptz THEN
        RAISE EXCEPTION 'TEST_FAILED: confirmed reservation was not moved safely';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM app_private.audit_logs
        WHERE event_type = 'reservation.rescheduled'
          AND entity_id = reservation_id::text
          AND details->>'old_slot_id' = old_slot_id::text
          AND details->>'new_slot_id' = new_slot_id::text
          AND details->>'reason' = 'weather_reschedule'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: reschedule audit event is missing';
    END IF;

    BEGIN
        PERFORM public.reschedule_reservation(
            reservation_id,
            new_slot_id,
            NULL,
            'weather_reschedule'
        );
        RAISE EXCEPTION 'TEST_FAILED: same-slot move was accepted';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SAME_SLOT' THEN RAISE; END IF;
    END;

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
        old_slot_id,
        '2099-08-10 09:00:00-04',
        'standard',
        'standard',
        'Cancelled Guest',
        'cancelled@example.com',
        1,
        0,
        'car',
        'cancelled',
        'refunded',
        1500,
        NULL
    )
    RETURNING id INTO cancelled_reservation_id;

    BEGIN
        PERFORM public.reschedule_reservation(
            cancelled_reservation_id,
            full_wave_slot_id,
            NULL,
            'weather_reschedule'
        );
        RAISE EXCEPTION 'TEST_FAILED: cancelled reservation was moved';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'RESERVATION_NOT_CONFIRMED' THEN RAISE; END IF;
    END;

    FOR index IN 0..3 LOOP
        INSERT INTO app_private.reservation_slots (
            starts_at,
            wave_starts_at,
            experience,
            is_open
        ) VALUES (
            '2099-08-12 13:00:00-04'::timestamptz
                + make_interval(mins => index * 10),
            '2099-08-12 13:00:00-04',
            'standard',
            true
        );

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
        )
        SELECT
            slot.id,
            slot.starts_at,
            'standard',
            'standard',
            'Capacity Guest ' || index,
            'capacity-' || index || '@example.com',
            1,
            0,
            'car',
            'confirmed',
            'paid',
            1500,
            NULL
        FROM app_private.reservation_slots AS slot
        WHERE slot.starts_at = (
            '2099-08-12 13:00:00-04'::timestamptz
                + make_interval(mins => index * 10)
        )
          AND slot.experience = 'standard';
    END LOOP;

    BEGIN
        PERFORM public.reschedule_reservation(
            reservation_id,
            full_wave_slot_id,
            NULL,
            'weather_reschedule'
        );
        RAISE EXCEPTION 'TEST_FAILED: move into a full standard wave was accepted';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN RAISE; END IF;
    END;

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
        private_wave_slot_id,
        '2099-08-13 15:00:00-04',
        'private',
        'private_standard',
        'Private Guest',
        'private@example.com',
        2,
        1,
        'suv',
        'confirmed',
        'paid',
        30000,
        NULL
    );

    BEGIN
        PERFORM public.reschedule_reservation(
            reservation_id,
            private_wave_slot_id,
            NULL,
            'weather_reschedule'
        );
        RAISE EXCEPTION 'TEST_FAILED: incompatible or private wave move was accepted';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN RAISE; END IF;
    END;

    SELECT public.get_admin_day_view('2099-08-11') INTO day_view;
    IF jsonb_array_length(day_view->'waves') <> 1
       OR NOT day_view::text LIKE '%Rainout Guest%'
       OR NOT day_view::text LIKE '%admin-reschedule-payment%' THEN
        RAISE EXCEPTION 'TEST_FAILED: protected day view is incomplete';
    END IF;

    SELECT public.get_admin_reschedule_slots(reservation_id) INTO open_slots;
    IF open_slots @> jsonb_build_array(
        jsonb_build_object('id', private_wave_slot_id)
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: incompatible private slot was offered';
    END IF;

    RAISE NOTICE 'PASS: admin rescheduling checks succeeded';
END;
$$;

ROLLBACK;
