-- Removes the pre-presale hardcoded total check and replaces it with
-- server-owned pricing_tiers enforcement. Safe to run once after
-- harden_reservation_infrastructure.sql.

BEGIN;

DO $$
DECLARE
    legacy_constraint record;
BEGIN
    FOR legacy_constraint IN
        SELECT constraint_name
        FROM information_schema.check_constraints
        WHERE constraint_schema = 'app_private'
          AND constraint_name IN (
              SELECT constraint_name
              FROM information_schema.constraint_column_usage
              WHERE table_schema = 'app_private'
                AND table_name = 'reservations'
                AND column_name = 'total_cents'
          )
    LOOP
        EXECUTE format(
            'ALTER TABLE app_private.reservations DROP CONSTRAINT %I',
            legacy_constraint.constraint_name
        );
    END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.enforce_reservation_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    tier_price integer;
    expected_total integer;
BEGIN
    SELECT unit_amount_cents INTO tier_price
    FROM app_private.pricing_tiers
    WHERE tier_type = NEW.tier_type
      AND is_active = true;

    IF tier_price IS NULL THEN
        RAISE EXCEPTION 'TIER_NOT_AVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    expected_total := CASE
        WHEN NEW.tier_type = 'standard'
            THEN tier_price * NEW.adult_count
        ELSE tier_price
    END;

    IF NEW.total_cents <> expected_total THEN
        RAISE EXCEPTION 'INVALID_RESERVATION_PRICE' USING ERRCODE = 'P0001';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reservations_enforce_server_price
    ON app_private.reservations;
CREATE TRIGGER reservations_enforce_server_price
BEFORE INSERT OR UPDATE OF total_cents, tier_type, adult_count
ON app_private.reservations
FOR EACH ROW
EXECUTE FUNCTION app_private.enforce_reservation_price();

REVOKE ALL ON FUNCTION app_private.enforce_reservation_price()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.enforce_reservation_price()
    TO service_role;

COMMIT;
