-- Optional reservation-contact ZIP for private travel-origin reporting.
-- Cardholder name and billing ZIP remain exclusively within Square.

BEGIN;

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS contact_postal_code text;

ALTER TABLE app_private.reservations
    DROP CONSTRAINT IF EXISTS reservations_contact_postal_code_check;

ALTER TABLE app_private.reservations
    ADD CONSTRAINT reservations_contact_postal_code_check CHECK (
        contact_postal_code IS NULL
        OR contact_postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'
    );

CREATE OR REPLACE FUNCTION public.create_reservation_hold(
    requested_slot_id uuid,
    requested_tier_type text,
    requested_customer_name text,
    requested_customer_email text,
    requested_contact_postal_code text,
    requested_adult_count integer,
    requested_child_count integer,
    requested_vehicle_type text,
    requested_invite_jti text DEFAULT NULL,
    requested_invite_email text DEFAULT NULL
)
RETURNS TABLE (
    id uuid,
    total_cents integer,
    customer_email text,
    tier_type text,
    hold_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    created_reservation record;
    normalized_postal_code text;
BEGIN
    normalized_postal_code := NULLIF(
        btrim(requested_contact_postal_code),
        ''
    );
    IF normalized_postal_code IS NOT NULL
       AND normalized_postal_code !~ '^[0-9]{5}(-[0-9]{4})?$' THEN
        RAISE EXCEPTION 'INVALID_CONTACT_POSTAL_CODE'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO created_reservation
    FROM public.create_reservation_hold(
        requested_slot_id,
        requested_tier_type,
        requested_customer_name,
        requested_customer_email,
        requested_adult_count,
        requested_child_count,
        requested_vehicle_type,
        requested_invite_jti,
        requested_invite_email
    );

    UPDATE app_private.reservations
    SET contact_postal_code = normalized_postal_code
    WHERE app_private.reservations.id = created_reservation.id;

    RETURN QUERY
    SELECT
        created_reservation.id,
        created_reservation.total_cents,
        created_reservation.customer_email,
        created_reservation.tier_type,
        created_reservation.hold_expires_at;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_admin_contact_postal_codes(
    requested_date date
)
RETURNS TABLE (
    reservation_id uuid,
    contact_postal_code text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT
    reservation.id,
    reservation.contact_postal_code
FROM app_private.reservations AS reservation
WHERE reservation.starts_at >= requested_date::timestamp
        AT TIME ZONE 'America/New_York'
  AND reservation.starts_at < (requested_date + 1)::timestamp
        AT TIME ZONE 'America/New_York';
$$;

CREATE OR REPLACE FUNCTION public.get_admin_contact_postal_codes(
    requested_date date
)
RETURNS TABLE (
    reservation_id uuid,
    contact_postal_code text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT *
FROM app_private.get_admin_contact_postal_codes(requested_date);
$$;

CREATE OR REPLACE FUNCTION app_private.get_admin_travel_zip_report()
RETURNS TABLE (
    reservation_date date,
    contact_postal_code text,
    experience text,
    tier_type text,
    adult_count integer,
    child_count integer,
    total_guests integer,
    vehicle_type text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT
    (reservation.starts_at AT TIME ZONE 'America/New_York')::date,
    reservation.contact_postal_code,
    reservation.experience,
    reservation.tier_type,
    reservation.adult_count,
    reservation.child_count,
    reservation.adult_count + reservation.child_count,
    reservation.vehicle_type
FROM app_private.reservations AS reservation
WHERE reservation.contact_postal_code IS NOT NULL
  AND reservation.status = 'confirmed'
  AND reservation.payment_status IN (
      'paid',
      'refund_pending',
      'partially_refunded'
  )
ORDER BY reservation.starts_at, reservation.id;
$$;

CREATE OR REPLACE FUNCTION public.get_admin_travel_zip_report()
RETURNS TABLE (
    reservation_date date,
    contact_postal_code text,
    experience text,
    tier_type text,
    adult_count integer,
    child_count integer,
    total_guests integer,
    vehicle_type text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT *
FROM app_private.get_admin_travel_zip_report();
$$;

REVOKE ALL ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, text, integer, integer, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, text, integer, integer, text, text, text
) TO service_role;

REVOKE ALL ON FUNCTION app_private.get_admin_contact_postal_codes(date)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_contact_postal_codes(date)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.get_admin_contact_postal_codes(date)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_contact_postal_codes(date)
    TO service_role;

REVOKE ALL ON FUNCTION app_private.get_admin_travel_zip_report()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_travel_zip_report()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.get_admin_travel_zip_report()
    TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_travel_zip_report()
    TO service_role;

COMMIT;
