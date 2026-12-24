BEGIN;

DO $$
DECLARE
    selected_slot_ids uuid[];
    first_reservation_id uuid;
    second_reservation_id uuid;
    stored_ip_hash text;
    first_ip_hash constant text := 'ip:' || repeat('a', 64);
    second_ip_hash constant text := 'ip:' || repeat('b', 64);
BEGIN
    SELECT array_agg(candidate.id ORDER BY candidate.starts_at)
    INTO selected_slot_ids
    FROM (
        SELECT DISTINCT ON (slot.wave_starts_at)
            slot.id,
            slot.starts_at,
            slot.wave_starts_at
        FROM app_private.reservation_slots AS slot
        WHERE slot.experience = 'standard'
          AND slot.is_open
          AND slot.starts_at > now()
          AND NOT EXISTS (
              SELECT 1
              FROM app_private.reservations AS reservation
              WHERE reservation.slot_id = slot.id
                AND reservation.status IN ('held', 'confirmed')
          )
        ORDER BY slot.wave_starts_at, slot.starts_at
        LIMIT 2
    ) AS candidate;

    IF coalesce(array_length(selected_slot_ids, 1), 0) < 2 THEN
        RAISE EXCEPTION 'Two open standard slots are required for verification.';
    END IF;

    SELECT id INTO first_reservation_id
    FROM public.create_reservation_hold(
        selected_slot_ids[1],
        'standard',
        'Abuse Limit Verification',
        'hold-limit-verification@example.com',
        '04981',
        first_ip_hash,
        1,
        0,
        'car',
        NULL,
        NULL
    );

    SELECT client_ip_hash INTO stored_ip_hash
    FROM app_private.reservations
    WHERE id = first_reservation_id;

    IF stored_ip_hash <> first_ip_hash THEN
        RAISE EXCEPTION 'The keyed client IP hash was not stored.';
    END IF;

    BEGIN
        PERFORM public.create_reservation_hold(
            selected_slot_ids[2],
            'standard',
            'Duplicate Email Verification',
            'HOLD-LIMIT-VERIFICATION@example.com',
            NULL,
            second_ip_hash,
            1,
            0,
            'car',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'A second active hold for the same email was accepted.';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'ACTIVE_HOLD_EXISTS' THEN
                RAISE;
            END IF;
    END;

    BEGIN
        PERFORM public.create_reservation_hold(
            selected_slot_ids[2],
            'standard',
            'Duplicate IP Verification',
            'different-hold-verification@example.com',
            NULL,
            first_ip_hash,
            1,
            0,
            'car',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'A second active hold for the same IP was accepted.';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'ACTIVE_HOLD_EXISTS' THEN
                RAISE;
            END IF;
    END;

    UPDATE app_private.reservations
    SET status = 'expired',
        hold_expires_at = NULL
    WHERE id = first_reservation_id;

    SELECT id INTO second_reservation_id
    FROM public.create_reservation_hold(
        selected_slot_ids[2],
        'standard',
        'Expired Hold Verification',
        'hold-limit-verification@example.com',
        NULL,
        first_ip_hash,
        1,
        0,
        'car',
        NULL,
        NULL
    );

    IF second_reservation_id IS NULL THEN
        RAISE EXCEPTION 'An expired hold still blocked a new hold.';
    END IF;

    RAISE NOTICE 'PASS: reservation hold abuse-limit checks succeeded';
END;
$$;

ROLLBACK;
