-- Creates 520 vehicle slots and 130 mutually exclusive Private Pass options.
-- No dates are put on sale by this script.
-- Re-running this script preserves existing slots and their open/closed state.

BEGIN;

WITH booking_dates AS (
    SELECT booking_date::date
    FROM generate_series(
        date '2027-08-01',
        date '2027-08-31',
        interval '1 day'
    ) AS dates(booking_date)
    WHERE extract(isodow FROM booking_date) BETWEEN 1 AND 6
),
waves AS (
    SELECT booking_date, wave_time
    FROM booking_dates
    CROSS JOIN unnest(ARRAY[
        time '06:00',
        time '09:00',
        time '12:00',
        time '15:00',
        time '18:00'
    ]) AS wave_times(wave_time)
),
slots AS (
    SELECT
        (booking_date + wave_time + arrival_offset)
            AT TIME ZONE 'America/New_York' AS starts_at,
        (booking_date + wave_time)
            AT TIME ZONE 'America/New_York' AS wave_starts_at,
        experience
    FROM waves
    CROSS JOIN (VALUES
        ('private', interval '0 minutes'),
        ('standard', interval '0 minutes'),
        ('standard', interval '10 minutes'),
        ('standard', interval '20 minutes'),
        ('standard', interval '30 minutes')
    ) AS slot_types(experience, arrival_offset)
)
INSERT INTO app_private.reservation_slots (
    starts_at,
    wave_starts_at,
    experience,
    is_open
)
SELECT starts_at, wave_starts_at, experience, false
FROM slots
ON CONFLICT (starts_at, experience) DO NOTHING;

DO $$
DECLARE
    standard_slot_count integer;
    private_option_count integer;
BEGIN
    SELECT
        count(*) FILTER (WHERE experience = 'standard'),
        count(*) FILTER (WHERE experience = 'private')
    INTO standard_slot_count, private_option_count
    FROM app_private.reservation_slots
    WHERE starts_at >= timestamptz '2027-08-01 00:00:00-04'
      AND starts_at < timestamptz '2027-09-01 00:00:00-04';

    IF standard_slot_count <> 520 THEN
        RAISE EXCEPTION
            'Expected 520 August 2027 vehicle slots, found %',
            standard_slot_count;
    END IF;

    IF private_option_count <> 130 THEN
        RAISE EXCEPTION
            'Expected 130 August 2027 Private Pass options, found %',
            private_option_count;
    END IF;
END;
$$;

COMMIT;

-- Open only approved dates in a separate SQL Editor run. Example:
-- UPDATE app_private.reservation_slots
-- SET is_open = true
-- WHERE starts_at >= timestamptz '2027-08-02 00:00:00-04'
--   AND starts_at < timestamptz '2027-08-03 00:00:00-04';