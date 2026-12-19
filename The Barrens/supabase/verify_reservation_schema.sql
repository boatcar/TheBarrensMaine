-- Run after reservation_schema.sql.
-- All test slots and reservations are rolled back at the end.

BEGIN;

INSERT INTO public.reservation_slots (
    starts_at,
    wave_starts_at,
    experience,
    is_open
)
VALUES
    ('2099-08-03 09:00:00-04', '2099-08-03 09:00:00-04', 'private', true),
    ('2099-08-03 09:00:00-04', '2099-08-03 09:00:00-04', 'standard', true),
    ('2099-08-03 09:10:00-04', '2099-08-03 09:00:00-04', 'standard', true),
    ('2099-08-03 09:20:00-04', '2099-08-03 09:00:00-04', 'standard', true),
    ('2099-08-03 09:30:00-04', '2099-08-03 09:00:00-04', 'standard', true),
    ('2099-08-03 12:00:00-04', '2099-08-03 12:00:00-04', 'private', true),
    ('2099-08-03 12:00:00-04', '2099-08-03 12:00:00-04', 'standard', true),
    ('2099-08-03 12:10:00-04', '2099-08-03 12:00:00-04', 'standard', true),
    ('2099-08-03 12:20:00-04', '2099-08-03 12:00:00-04', 'standard', true),
    ('2099-08-03 12:30:00-04', '2099-08-03 12:00:00-04', 'standard', true);

DO $$
DECLARE
    standard_nine_id uuid;
    standard_nine_ten_id uuid;
    private_nine_id uuid;
    standard_noon_id uuid;
    private_noon_id uuid;
    created_hold public.reservations;
BEGIN
    SELECT id INTO standard_nine_id
    FROM public.reservation_slots
    WHERE starts_at = '2099-08-03 09:00:00-04'
      AND experience = 'standard';

    SELECT id INTO standard_nine_ten_id
    FROM public.reservation_slots
    WHERE starts_at = '2099-08-03 09:10:00-04'
      AND experience = 'standard';

    SELECT id INTO private_nine_id
    FROM public.reservation_slots
    WHERE starts_at = '2099-08-03 09:00:00-04'
      AND experience = 'private';

    SELECT id INTO standard_noon_id
    FROM public.reservation_slots
    WHERE starts_at = '2099-08-03 12:00:00-04'
      AND experience = 'standard';

    SELECT id INTO private_noon_id
    FROM public.reservation_slots
    WHERE starts_at = '2099-08-03 12:00:00-04'
      AND experience = 'private';

    SELECT * INTO created_hold
    FROM public.create_reservation_hold(
        standard_nine_id,
        'Standard Test Guest',
        'standard@example.com',
        2,
        1,
        'car'
    );

    IF created_hold.total_cents <> 3000
       OR created_hold.status <> 'held'
       OR created_hold.hold_expires_at IS NULL THEN
        RAISE EXCEPTION 'TEST_FAILED: standard hold values are incorrect'
            USING ERRCODE = 'P0002';
    END IF;

    -- A different Standard arrival in the same wave remains bookable.
    PERFORM public.create_reservation_hold(
        standard_nine_ten_id,
        'Second Standard Guest',
        'second-standard@example.com',
        1,
        0,
        'suv'
    );

    -- The exact same Standard slot cannot be held twice.
    BEGIN
        PERFORM public.create_reservation_hold(
            standard_nine_id,
            'Duplicate Test Guest',
            'duplicate@example.com',
            1,
            0,
            'car'
        );
        RAISE EXCEPTION 'TEST_FAILED: duplicate Standard slot was accepted'
            USING ERRCODE = 'P0002';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN
                RAISE;
            END IF;
    END;

    -- A Private Pass cannot take a wave containing Standard reservations.
    BEGIN
        PERFORM public.create_reservation_hold(
            private_nine_id,
            'Conflicting Private Guest',
            'private-conflict@example.com',
            2,
            0,
            'car'
        );
        RAISE EXCEPTION 'TEST_FAILED: Private Pass overlapped Standard holds'
            USING ERRCODE = 'P0002';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN
                RAISE;
            END IF;
    END;

    SELECT * INTO created_hold
    FROM public.create_reservation_hold(
        private_noon_id,
        'Private Test Guest',
        'private@example.com',
        3,
        1,
        'minivan'
    );

    IF created_hold.total_cents <> 30000
       OR created_hold.experience <> 'private' THEN
        RAISE EXCEPTION 'TEST_FAILED: Private Pass hold values are incorrect'
            USING ERRCODE = 'P0002';
    END IF;

    -- No Standard arrival can enter a wave held by a Private Pass.
    BEGIN
        PERFORM public.create_reservation_hold(
            standard_noon_id,
            'Conflicting Standard Guest',
            'standard-conflict@example.com',
            1,
            0,
            'car'
        );
        RAISE EXCEPTION 'TEST_FAILED: Standard hold overlapped Private Pass'
            USING ERRCODE = 'P0002';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN
                RAISE;
            END IF;
    END;

    RAISE NOTICE 'PASS: reservation hold and Private Pass exclusivity checks succeeded';
END;
$$;

ROLLBACK;