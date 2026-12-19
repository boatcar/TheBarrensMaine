-- Run once if the original reservation_schema.sql has already been applied.
-- Existing reservations must have their actual vehicle type before this update.

BEGIN;

DO $$
DECLARE
    old_constraint text;
    matching_constraints integer;
BEGIN
    SELECT count(*), min(conname::text)
    INTO matching_constraints, old_constraint
    FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.reservations'::regclass
      AND contype = 'c'
      AND pg_catalog.pg_get_constraintdef(oid) LIKE '%family_exception_approved%';

    IF matching_constraints <> 1 THEN
        RAISE EXCEPTION 'Expected the original family-exception constraint; this update may have already been applied.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.reservations WHERE vehicle_type IS NULL) THEN
        RAISE EXCEPTION 'Set the actual vehicle_type for every existing reservation before applying this update.';
    END IF;

    EXECUTE format('ALTER TABLE public.reservations DROP CONSTRAINT %I', old_constraint);
END $$;

ALTER TABLE public.reservations
    ALTER COLUMN vehicle_type SET NOT NULL,
    ADD CONSTRAINT reservations_party_size_by_vehicle CHECK (
        adult_count + child_count <= CASE
            WHEN experience = 'standard' AND vehicle_type IN ('suv', 'minivan') THEN 8
            ELSE 5
        END
    );

COMMENT ON COLUMN public.reservations.family_exception_approved IS
    'Legacy field retained for existing data; guest limits now depend on experience and vehicle type.';

COMMIT;
