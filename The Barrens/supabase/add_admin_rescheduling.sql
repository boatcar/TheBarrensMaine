-- Protected admin wave calendar and transactional reservation rescheduling.
-- Run after update_reservation_business_rules.sql.

BEGIN;

DO $$
DECLARE
    legacy_constraint record;
BEGIN
    FOR legacy_constraint IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'app_private.reservations'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%payment_status%'
    LOOP
        EXECUTE format(
            'ALTER TABLE app_private.reservations DROP CONSTRAINT %I',
            legacy_constraint.conname
        );
    END LOOP;
END;
$$;

ALTER TABLE app_private.reservations
    ADD CONSTRAINT reservations_payment_status_check CHECK (
        payment_status IN (
            'unpaid',
            'paid',
            'refund_pending',
            'partially_refunded',
            'refunded'
        )
    ),
    ADD CONSTRAINT reservations_confirmed_payment_state CHECK (
        status <> 'confirmed'
        OR payment_status IN ('paid', 'refund_pending', 'partially_refunded')
    );

CREATE OR REPLACE FUNCTION app_private.reschedule_reservation(
    requested_reservation_id uuid,
    requested_new_slot_id uuid,
    requested_actor_id uuid DEFAULT NULL,
    requested_reason text DEFAULT 'weather_reschedule'
)
RETURNS TABLE (
    id uuid,
    slot_id uuid,
    starts_at timestamptz,
    wave_starts_at timestamptz,
    customer_name text,
    customer_email text,
    tier_type text,
    vehicle_type text,
    adult_count integer,
    child_count integer,
    status text,
    payment_status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    target_reservation app_private.reservations;
    old_slot app_private.reservation_slots;
    new_slot app_private.reservation_slots;
    old_wave_lock bigint;
    new_wave_lock bigint;
    active_standard_count integer;
    has_active_private boolean;
    normalized_reason text;
BEGIN
    normalized_reason := btrim(requested_reason);
    IF requested_reservation_id IS NULL
       OR requested_new_slot_id IS NULL
       OR normalized_reason IS NULL
       OR char_length(normalized_reason) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'INVALID_RESCHEDULE_REQUEST' USING ERRCODE = 'P0001';
    END IF;

    SELECT reservation.* INTO target_reservation
    FROM app_private.reservations AS reservation
    WHERE reservation.id = requested_reservation_id
    FOR UPDATE;

    IF target_reservation.id IS NULL THEN
        RAISE EXCEPTION 'RESERVATION_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    IF target_reservation.status <> 'confirmed' THEN
        RAISE EXCEPTION 'RESERVATION_NOT_CONFIRMED' USING ERRCODE = 'P0001';
    END IF;
    IF target_reservation.slot_id = requested_new_slot_id THEN
        RAISE EXCEPTION 'SAME_SLOT' USING ERRCODE = 'P0001';
    END IF;

    SELECT slot.* INTO old_slot
    FROM app_private.reservation_slots AS slot
    WHERE slot.id = target_reservation.slot_id;

    SELECT slot.* INTO new_slot
    FROM app_private.reservation_slots AS slot
    WHERE slot.id = requested_new_slot_id
    FOR UPDATE;

    IF new_slot.id IS NULL
       OR NOT new_slot.is_open
       OR new_slot.starts_at <= now()
       OR (
           target_reservation.tier_type = 'standard'
           AND new_slot.experience <> 'standard'
       )
       OR (
           target_reservation.tier_type IN (
               'private_standard',
               'private_presale'
           )
           AND new_slot.experience <> 'private'
       ) THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    old_wave_lock := pg_catalog.hashtextextended(
        old_slot.wave_starts_at::text,
        0
    );
    new_wave_lock := pg_catalog.hashtextextended(
        new_slot.wave_starts_at::text,
        0
    );
    PERFORM pg_catalog.pg_advisory_xact_lock(
        LEAST(old_wave_lock, new_wave_lock)
    );
    IF old_wave_lock <> new_wave_lock THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            GREATEST(old_wave_lock, new_wave_lock)
        );
    END IF;

    UPDATE app_private.reservations AS reservation
    SET status = 'expired',
        hold_expires_at = NULL
    FROM app_private.reservation_slots AS slot
    WHERE reservation.slot_id = slot.id
      AND slot.wave_starts_at = new_slot.wave_starts_at
      AND reservation.status = 'held'
      AND reservation.hold_expires_at <= now();

    SELECT
        count(*) FILTER (WHERE reservation.tier_type = 'standard'),
        COALESCE(bool_or(
            reservation.tier_type IN ('private_standard', 'private_presale')
        ), false)
    INTO active_standard_count, has_active_private
    FROM app_private.reservations AS reservation
    JOIN app_private.reservation_slots AS slot
      ON slot.id = reservation.slot_id
    WHERE slot.wave_starts_at = new_slot.wave_starts_at
      AND reservation.status IN ('held', 'confirmed');

    IF target_reservation.tier_type = 'standard' THEN
        IF has_active_private
           OR active_standard_count >= 4
           OR EXISTS (
               SELECT 1
               FROM app_private.reservations AS reservation
               WHERE reservation.slot_id = new_slot.id
                 AND reservation.status IN ('held', 'confirmed')
           ) THEN
            RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
        END IF;
    ELSIF has_active_private OR active_standard_count > 0 THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    UPDATE app_private.reservations AS reservation
    SET slot_id = new_slot.id,
        starts_at = new_slot.starts_at,
        status = 'confirmed'
    WHERE reservation.id = target_reservation.id;

    INSERT INTO app_private.audit_logs (
        event_type,
        entity_type,
        entity_id,
        details
    ) VALUES (
        'reservation.rescheduled',
        'reservation',
        target_reservation.id::text,
        jsonb_build_object(
            'old_slot_id', old_slot.id,
            'new_slot_id', new_slot.id,
            'old_starts_at', old_slot.starts_at,
            'new_starts_at', new_slot.starts_at,
            'reason', normalized_reason,
            'actor_id', requested_actor_id
        )
    );

    RETURN QUERY
    SELECT
        reservation.id,
        reservation.slot_id,
        reservation.starts_at,
        new_slot.wave_starts_at,
        reservation.customer_name,
        reservation.customer_email,
        reservation.tier_type,
        reservation.vehicle_type,
        reservation.adult_count,
        reservation.child_count,
        reservation.status,
        reservation.payment_status
    FROM app_private.reservations AS reservation
    WHERE reservation.id = target_reservation.id;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_admin_day_view(
    requested_date date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    day_start timestamptz;
    day_end timestamptz;
    result jsonb;
BEGIN
    IF requested_date IS NULL THEN
        RAISE EXCEPTION 'INVALID_DATE' USING ERRCODE = 'P0001';
    END IF;

    day_start := requested_date::timestamp
        AT TIME ZONE 'America/New_York';
    day_end := (requested_date + 1)::timestamp
        AT TIME ZONE 'America/New_York';

    WITH day_slots AS (
        SELECT slot.*
        FROM app_private.reservation_slots AS slot
        WHERE slot.starts_at >= day_start
          AND slot.starts_at < day_end
    ),
    active_occupancy AS (
        SELECT
            slot.wave_starts_at,
            count(*) FILTER (
                WHERE reservation.tier_type = 'standard'
            ) AS standard_count,
            COALESCE(bool_or(
                reservation.tier_type IN (
                    'private_standard',
                    'private_presale'
                )
            ), false) AS has_private
        FROM app_private.reservations AS reservation
        JOIN day_slots AS slot ON slot.id = reservation.slot_id
        WHERE reservation.status = 'confirmed'
           OR (
               reservation.status = 'held'
               AND reservation.hold_expires_at > now()
           )
        GROUP BY slot.wave_starts_at
    ),
    waves AS (
        SELECT DISTINCT slot.wave_starts_at
        FROM day_slots AS slot
    )
    SELECT jsonb_build_object(
        'date', requested_date,
        'waves',
        COALESCE(jsonb_agg(
            jsonb_build_object(
                'wave_starts_at', wave.wave_starts_at,
                'standard_count', COALESCE(occupancy.standard_count, 0),
                'remaining_standard_capacity', CASE
                    WHEN COALESCE(occupancy.has_private, false) THEN 0
                    ELSE GREATEST(
                        4 - COALESCE(occupancy.standard_count, 0),
                        0
                    )
                END,
                'has_private', COALESCE(occupancy.has_private, false),
                'slots', (
                    SELECT COALESCE(jsonb_agg(
                        jsonb_build_object(
                            'id', slot.id,
                            'starts_at', slot.starts_at,
                            'experience', slot.experience,
                            'is_open', slot.is_open,
                            'reservations', (
                                SELECT COALESCE(jsonb_agg(
                                    jsonb_build_object(
                                        'id', reservation.id,
                                        'customer_name',
                                            reservation.customer_name,
                                        'customer_email',
                                            reservation.customer_email,
                                        'tier_type', reservation.tier_type,
                                        'vehicle_type',
                                            reservation.vehicle_type,
                                        'adult_count',
                                            reservation.adult_count,
                                        'child_count',
                                            reservation.child_count,
                                        'status', reservation.status,
                                        'payment_status',
                                            reservation.payment_status,
                                        'square_payment_id',
                                            reservation.square_payment_id
                                    )
                                    ORDER BY reservation.created_at
                                ), '[]'::jsonb)
                                FROM app_private.reservations AS reservation
                                WHERE reservation.slot_id = slot.id
                            )
                        )
                        ORDER BY slot.starts_at, slot.experience
                    ), '[]'::jsonb)
                    FROM day_slots AS slot
                    WHERE slot.wave_starts_at = wave.wave_starts_at
                )
            )
            ORDER BY wave.wave_starts_at
        ), '[]'::jsonb)
    ) INTO result
    FROM waves AS wave
    LEFT JOIN active_occupancy AS occupancy
      ON occupancy.wave_starts_at = wave.wave_starts_at;

    RETURN COALESCE(
        result,
        jsonb_build_object('date', requested_date, 'waves', '[]'::jsonb)
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_admin_reschedule_slots(
    requested_reservation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    target_reservation app_private.reservations;
    result jsonb;
BEGIN
    SELECT reservation.* INTO target_reservation
    FROM app_private.reservations AS reservation
    WHERE reservation.id = requested_reservation_id;

    IF target_reservation.id IS NULL THEN
        RAISE EXCEPTION 'RESERVATION_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    IF target_reservation.status <> 'confirmed' THEN
        RAISE EXCEPTION 'RESERVATION_NOT_CONFIRMED' USING ERRCODE = 'P0001';
    END IF;

    WITH active_reservations AS (
        SELECT
            reservation.slot_id,
            reservation.tier_type,
            slot.wave_starts_at
        FROM app_private.reservations AS reservation
        JOIN app_private.reservation_slots AS slot
          ON slot.id = reservation.slot_id
        WHERE reservation.status = 'confirmed'
           OR (
               reservation.status = 'held'
               AND reservation.hold_expires_at > now()
           )
    ),
    occupancy AS (
        SELECT
            wave_starts_at,
            count(*) FILTER (WHERE tier_type = 'standard')
                AS standard_count,
            COALESCE(bool_or(
                tier_type IN ('private_standard', 'private_presale')
            ), false) AS has_private
        FROM active_reservations
        GROUP BY wave_starts_at
    )
    SELECT COALESCE(jsonb_agg(
        jsonb_build_object(
            'id', slot.id,
            'starts_at', slot.starts_at,
            'wave_starts_at', slot.wave_starts_at,
            'experience', slot.experience
        )
        ORDER BY slot.starts_at
    ), '[]'::jsonb) INTO result
    FROM app_private.reservation_slots AS slot
    LEFT JOIN occupancy
      ON occupancy.wave_starts_at = slot.wave_starts_at
    WHERE slot.id <> target_reservation.slot_id
      AND slot.is_open = true
      AND slot.starts_at > now()
      AND (
          (
              target_reservation.tier_type = 'standard'
              AND slot.experience = 'standard'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) < 4
              AND NOT EXISTS (
                  SELECT 1
                  FROM active_reservations AS active
                  WHERE active.slot_id = slot.id
              )
          )
          OR (
              target_reservation.tier_type IN (
                  'private_standard',
                  'private_presale'
              )
              AND slot.experience = 'private'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) = 0
          )
      );

    RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.record_reschedule_notification(
    requested_reservation_id uuid,
    requested_actor_id uuid,
    requested_status text,
    requested_message_id text DEFAULT NULL,
    requested_error text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF requested_status NOT IN ('delivered', 'failed') THEN
        RAISE EXCEPTION 'INVALID_NOTIFICATION_STATUS' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO app_private.audit_logs (
        event_type,
        entity_type,
        entity_id,
        details
    ) VALUES (
        'reservation.reschedule_notification_' || requested_status,
        'reservation',
        requested_reservation_id::text,
        jsonb_build_object(
            'channel', 'email',
            'actor_id', requested_actor_id,
            'message_id', requested_message_id,
            'error', left(requested_error, 500)
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.reschedule_reservation(
    requested_reservation_id uuid,
    requested_new_slot_id uuid,
    requested_actor_id uuid DEFAULT NULL,
    requested_reason text DEFAULT 'weather_reschedule'
)
RETURNS TABLE (
    id uuid,
    slot_id uuid,
    starts_at timestamptz,
    wave_starts_at timestamptz,
    customer_name text,
    customer_email text,
    tier_type text,
    vehicle_type text,
    adult_count integer,
    child_count integer,
    status text,
    payment_status text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT *
FROM app_private.reschedule_reservation(
    requested_reservation_id,
    requested_new_slot_id,
    requested_actor_id,
    requested_reason
);
$$;

CREATE OR REPLACE FUNCTION public.get_admin_day_view(
    requested_date date
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.get_admin_day_view(requested_date);
$$;

CREATE OR REPLACE FUNCTION public.get_admin_reschedule_slots(
    requested_reservation_id uuid
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.get_admin_reschedule_slots(requested_reservation_id);
$$;

CREATE OR REPLACE FUNCTION public.record_reschedule_notification(
    requested_reservation_id uuid,
    requested_actor_id uuid,
    requested_status text,
    requested_message_id text DEFAULT NULL,
    requested_error text DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.record_reschedule_notification(
    requested_reservation_id,
    requested_actor_id,
    requested_status,
    requested_message_id,
    requested_error
);
$$;

REVOKE ALL ON FUNCTION app_private.reschedule_reservation(
    uuid, uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.get_admin_day_view(date)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.get_admin_reschedule_slots(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.record_reschedule_notification(
    uuid, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reschedule_reservation(
    uuid, uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_day_view(date)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_reschedule_slots(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_reschedule_notification(
    uuid, uuid, text, text, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_private.reschedule_reservation(
    uuid, uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.get_admin_day_view(date)
    TO service_role;
GRANT EXECUTE ON FUNCTION app_private.get_admin_reschedule_slots(uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION app_private.record_reschedule_notification(
    uuid, uuid, text, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.reschedule_reservation(
    uuid, uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_day_view(date)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_reschedule_slots(uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.record_reschedule_notification(
    uuid, uuid, text, text, text
) TO service_role;

COMMIT;
