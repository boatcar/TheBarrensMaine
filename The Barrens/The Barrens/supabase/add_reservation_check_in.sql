-- Add authenticated field-day check-in state to private reservations.
-- Run after add_admin_rescheduling.sql.

BEGIN;

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS checked_in_at timestamptz;

CREATE INDEX IF NOT EXISTS reservations_checked_in_at
    ON app_private.reservations (checked_in_at)
    WHERE checked_in_at IS NOT NULL;

CREATE OR REPLACE FUNCTION app_private.get_admin_check_in_states(
    requested_date date
)
RETURNS TABLE (
    reservation_id uuid,
    checked_in_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    day_start timestamptz;
    day_end timestamptz;
BEGIN
    IF requested_date IS NULL THEN
        RAISE EXCEPTION 'INVALID_DATE' USING ERRCODE = 'P0001';
    END IF;

    day_start := requested_date::timestamp
        AT TIME ZONE 'America/New_York';
    day_end := (requested_date + 1)::timestamp
        AT TIME ZONE 'America/New_York';

    RETURN QUERY
    SELECT reservation.id, reservation.checked_in_at
    FROM app_private.reservations AS reservation
    WHERE reservation.starts_at >= day_start
      AND reservation.starts_at < day_end
    ORDER BY reservation.starts_at, reservation.created_at;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.get_admin_check_in_states(
    requested_date date
)
RETURNS TABLE (
    reservation_id uuid,
    checked_in_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT *
FROM app_private.get_admin_check_in_states(requested_date);
$$;

CREATE OR REPLACE FUNCTION public.set_reservation_check_in(
    requested_reservation_id uuid,
    requested_checked_in boolean,
    requested_actor_id uuid
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.set_reservation_check_in(
    requested_reservation_id,
    requested_checked_in,
    requested_actor_id
);
$$;

REVOKE ALL ON FUNCTION app_private.get_admin_check_in_states(date)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.set_reservation_check_in(
    uuid, boolean, uuid
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_check_in_states(date)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_reservation_check_in(
    uuid, boolean, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_private.get_admin_check_in_states(date)
    TO service_role;
GRANT EXECUTE ON FUNCTION app_private.set_reservation_check_in(
    uuid, boolean, uuid
) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_check_in_states(date)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.set_reservation_check_in(
    uuid, boolean, uuid
) TO service_role;

COMMIT;
