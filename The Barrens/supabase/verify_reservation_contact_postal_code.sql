BEGIN;

DO $$
DECLARE
    selected_slot_id uuid;
    created_reservation_id uuid;
    stored_postal_code text;
BEGIN
    SELECT slot.id INTO selected_slot_id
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
    ORDER BY slot.starts_at
    LIMIT 1;

    IF selected_slot_id IS NULL THEN
        RAISE EXCEPTION 'No open standard slot is available for verification.';
    END IF;

    SELECT id INTO created_reservation_id
    FROM public.create_reservation_hold(
        selected_slot_id,
        'standard',
        'Postal Code Verification',
        'postal-code-verification@example.com',
        '04981',
        1,
        0,
        'car',
        NULL,
        NULL
    );

    SELECT contact_postal_code INTO stored_postal_code
    FROM app_private.reservations
    WHERE id = created_reservation_id;

    IF stored_postal_code <> '04981' THEN
        RAISE EXCEPTION 'Reservation contact ZIP was not stored.';
    END IF;

    BEGIN
        PERFORM public.create_reservation_hold(
            selected_slot_id,
            'standard',
            'Invalid Postal Code Verification',
            'invalid-postal-code@example.com',
            'INVALID',
            1,
            0,
            'car',
            NULL,
            NULL
        );
        RAISE EXCEPTION 'Malformed contact ZIP was accepted.';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'INVALID_CONTACT_POSTAL_CODE' THEN
                RAISE;
            END IF;
    END;

    RAISE NOTICE 'PASS: reservation contact postal code checks succeeded';
END;
$$;

ROLLBACK;
