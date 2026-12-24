BEGIN;

CREATE OR REPLACE FUNCTION app_private.get_availability()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
WITH active_reservations AS (
    SELECT
        reservation.slot_id,
        slot.wave_starts_at,
        reservation.tier_type
    FROM app_private.reservations AS reservation
    JOIN app_private.reservation_slots AS slot
      ON slot.id = reservation.slot_id
    WHERE reservation.status = 'confirmed'
       OR (
           reservation.status = 'held'
           AND reservation.hold_expires_at > now()
       )
),
wave_occupancy AS (
    SELECT
        wave_starts_at,
        count(*) FILTER (WHERE tier_type = 'standard') AS standard_count,
        COALESCE(bool_or(
            tier_type IN ('private_standard', 'private_presale')
        ), false) AS has_private
    FROM active_reservations
    GROUP BY wave_starts_at
),
available_slots AS (
    SELECT slot.*
    FROM app_private.reservation_slots AS slot
    LEFT JOIN wave_occupancy AS occupancy
      ON occupancy.wave_starts_at = slot.wave_starts_at
    WHERE slot.is_open = true
      AND slot.starts_at >= now()
      AND (
          (
              slot.experience = 'standard'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) < 4
              AND NOT EXISTS (
                  SELECT 1
                  FROM active_reservations AS active
                  WHERE active.slot_id = slot.id
              )
          )
          OR (
              slot.experience = 'private'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) = 0
          )
      )
),
private_waves AS (
    SELECT wave_starts_at
    FROM wave_occupancy
    WHERE has_private
),
standard_waves AS (
    SELECT wave_starts_at
    FROM wave_occupancy
    WHERE standard_count > 0
      AND NOT has_private
)
SELECT jsonb_build_object(
    'slots',
    COALESCE((
        SELECT jsonb_agg(
            jsonb_build_object(
                'id', id,
                'starts_at', starts_at,
                'wave_starts_at', wave_starts_at,
                'experience', experience
            )
            ORDER BY starts_at
        )
        FROM available_slots
    ), '[]'::jsonb),
    'privateBookedWaves',
    COALESCE((
        SELECT jsonb_agg(wave_starts_at ORDER BY wave_starts_at)
        FROM private_waves
    ), '[]'::jsonb),
    'standardBookedWaves',
    COALESCE((
        SELECT jsonb_agg(wave_starts_at ORDER BY wave_starts_at)
        FROM standard_waves
    ), '[]'::jsonb),
    'privatePresaleExpiresAt',
    (
        SELECT expires_at
        FROM app_private.pricing_tiers
        WHERE tier_type = 'private_presale'
          AND is_active = true
        LIMIT 1
    )
);
$$;

COMMIT;
