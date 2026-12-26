-- A guest whose offered spot was never bought still arrives for their wave.
-- Checking them in withdraws the offer (back to confirmed) unless another
-- guest currently holds the spot in checkout.
CREATE OR REPLACE FUNCTION app_private.set_reservation_check_in(
    requested_reservation_id uuid,
    requested_checked_in boolean,
    requested_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    reservation app_private.reservations;
    new_checked_in_at timestamptz;
BEGIN
    IF requested_reservation_id IS NULL
       OR requested_checked_in IS NULL
       OR requested_actor_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_CHECK_IN_REQUEST' USING ERRCODE = 'P0001';
    END IF;

    SELECT current_reservation.* INTO reservation
    FROM app_private.reservations AS current_reservation
    WHERE current_reservation.id = requested_reservation_id
    FOR UPDATE;

    IF reservation.id IS NULL THEN
        RAISE EXCEPTION 'RESERVATION_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;

    IF reservation.status = 'offered_to_waitlist'
       AND reservation.payment_status = 'paid' THEN
        IF EXISTS (
            SELECT 1
            FROM app_private.reservations AS hold
            WHERE hold.replaces_reservation_id = reservation.id
              AND hold.status = 'held'
              AND hold.hold_expires_at > now()
        ) THEN
            RAISE EXCEPTION 'RESERVATION_NOT_CHECK_IN_ELIGIBLE'
                USING ERRCODE = 'P0001';
        END IF;
        UPDATE app_private.reservations
        SET status = 'confirmed',
            offered_to_waitlist_at = NULL
        WHERE id = reservation.id
        RETURNING * INTO reservation;
    END IF;

    IF reservation.status <> 'confirmed'
       OR reservation.payment_status <> 'paid' THEN
        RAISE EXCEPTION 'RESERVATION_NOT_CHECK_IN_ELIGIBLE'
            USING ERRCODE = 'P0001';
    END IF;

    new_checked_in_at := CASE
        WHEN requested_checked_in
            THEN COALESCE(reservation.checked_in_at, now())
        ELSE NULL
    END;

    IF reservation.checked_in_at IS DISTINCT FROM new_checked_in_at THEN
        UPDATE app_private.reservations
        SET checked_in_at = new_checked_in_at
        WHERE id = reservation.id;

        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            CASE
                WHEN requested_checked_in
                    THEN 'reservation.checked_in'
                ELSE 'reservation.check_in_reversed'
            END,
            'reservation',
            reservation.id::text,
            jsonb_build_object(
                'actor_id', requested_actor_id,
                'checked_in_at', new_checked_in_at,
                'recorded_at', now()
            )
        );
    END IF;

    RETURN jsonb_build_object(
        'reservation_id', reservation.id,
        'checked_in_at', new_checked_in_at
    );
END;
$$;
