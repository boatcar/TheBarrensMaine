-- Opens every generated Monday-Saturday reservation wave in August 2027.
-- Run seed_reservation_slots.sql first.

BEGIN;

DO $$
DECLARE
    expected_slot_count integer;
BEGIN
    SELECT count(*)
    INTO expected_slot_count
    FROM app_private.reservation_slots
    WHERE starts_at >= timestamptz '2027-08-01 00:00:00-04'
      AND starts_at < timestamptz '2027-09-01 00:00:00-04';

    IF expected_slot_count <> 650 THEN
        RAISE EXCEPTION
            'Expected 650 seeded August 2027 reservation options, found %. Run seed_reservation_slots.sql first.',
            expected_slot_count;
    END IF;
END;
$$;

UPDATE app_private.reservation_slots
SET is_open = true
WHERE starts_at >= timestamptz '2027-08-01 00:00:00-04'
  AND starts_at < timestamptz '2027-09-01 00:00:00-04'
  AND extract(
      isodow FROM starts_at AT TIME ZONE 'America/New_York'
  ) BETWEEN 1 AND 6;

DO $$
DECLARE
    open_standard_count integer;
    open_private_count integer;
BEGIN
    SELECT
        count(*) FILTER (WHERE experience = 'standard'),
        count(*) FILTER (WHERE experience = 'private')
    INTO open_standard_count, open_private_count
    FROM app_private.reservation_slots
    WHERE starts_at >= timestamptz '2027-08-01 00:00:00-04'
      AND starts_at < timestamptz '2027-09-01 00:00:00-04'
      AND is_open = true;

    IF open_standard_count <> 520 OR open_private_count <> 130 THEN
        RAISE EXCEPTION
            'Expected 520 open standard slots and 130 open private options, found % and %.',
            open_standard_count,
            open_private_count;
    END IF;
END;
$$;

COMMIT;
