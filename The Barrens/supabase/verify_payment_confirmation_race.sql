-- Run after update_reservation_business_rules.sql. All test rows are rolled back.

BEGIN;

DO $$
DECLARE
    lease_slot_id uuid;
    conflict_slot_id uuid;
    held_reservation record;
    expired_reservation_id uuid;
    result boolean;
BEGIN
    INSERT INTO app_private.reservation_slots (
        starts_at,
        wave_starts_at,
        experience,
        is_open
    ) VALUES
        (
            '2099-08-20 09:00:00-04',
            '2099-08-20 09:00:00-04',
            'standard',
            true
        ),
        (
            '2099-08-21 09:00:00-04',
            '2099-08-21 09:00:00-04',
            'standard',
            true
        );

    SELECT id INTO lease_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-20 09:00:00-04'
      AND experience = 'standard';

    SELECT id INTO conflict_slot_id
    FROM app_private.reservation_slots
    WHERE starts_at = '2099-08-21 09:00:00-04'
      AND experience = 'standard';

    SELECT * INTO held_reservation
    FROM public.create_reservation_hold(
        lease_slot_id,
        'standard',
        'Payment Lease Test',
        'payment-lease@example.com',
        1,
        0,
        'car',
        NULL,
        NULL
    );

    SELECT public.begin_reservation_payment(held_reservation.id) INTO result;
    IF NOT result OR NOT EXISTS (
        SELECT 1
        FROM app_private.reservations
        WHERE id = held_reservation.id
          AND status = 'held'
          AND hold_expires_at >= now() + interval '29 minutes 50 seconds'
          AND hold_expires_at <= now() + interval '30 minutes 10 seconds'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: payment lease was not extended atomically';
    END IF;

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
        conflict_slot_id,
        '2099-08-21 09:00:00-04',
        'standard',
        'standard',
        'Expired Payment Test',
        'expired-payment@example.com',
        1,
        0,
        'car',
        'expired',
        'unpaid',
        1500,
        NULL
    )
    RETURNING id INTO expired_reservation_id;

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
        conflict_slot_id,
        '2099-08-21 09:00:00-04',
        'standard',
        'standard',
        'Replacement Booking',
        'replacement@example.com',
        1,
        0,
        'car',
        'confirmed',
        'paid',
        1500,
        NULL
    );

    SELECT public.reconcile_square_payment(
        expired_reservation_id,
        'late-completed-payment',
        'COMPLETED',
        1500,
        'USD',
        'TEST_LOCATION',
        'TEST_LOCATION',
        'NORMAL',
        50,
        NULL,
        now()
    ) INTO result;

    IF result OR EXISTS (
        SELECT 1
        FROM app_private.reservations
        WHERE id = expired_reservation_id
          AND status = 'confirmed'
    ) OR NOT EXISTS (
        SELECT 1
        FROM app_private.audit_logs
        WHERE event_type = 'payment.inventory_conflict'
          AND entity_id = expired_reservation_id::text
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: late payment reclaimed occupied inventory';
    END IF;

    RAISE NOTICE 'PASS: payment confirmation race checks succeeded';
END;
$$;

ROLLBACK;
