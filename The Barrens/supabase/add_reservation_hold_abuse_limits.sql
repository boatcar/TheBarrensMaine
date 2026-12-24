-- Limit each normalized email or hashed client IP to one active unpaid hold.

BEGIN;

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS client_ip_hash text;

ALTER TABLE app_private.reservations
    DROP CONSTRAINT IF EXISTS reservations_client_ip_hash_check;

ALTER TABLE app_private.reservations
    ADD CONSTRAINT reservations_client_ip_hash_check CHECK (
        client_ip_hash IS NULL
        OR client_ip_hash ~ '^ip:[0-9a-f]{64}$'
    );

CREATE INDEX IF NOT EXISTS reservations_active_unpaid_email
    ON app_private.reservations (customer_email)
    WHERE status = 'held' AND payment_status = 'unpaid';

CREATE INDEX IF NOT EXISTS reservations_active_unpaid_ip_hash
    ON app_private.reservations (client_ip_hash)
    WHERE status = 'held'
      AND payment_status = 'unpaid'
      AND client_ip_hash IS NOT NULL;

DROP FUNCTION IF EXISTS public.create_reservation_hold(
    uuid, text, text, text, text, text, integer, integer, text, text, text
);

CREATE FUNCTION public.create_reservation_hold(
    requested_slot_id uuid,
    requested_tier_type text,
    requested_customer_name text,
    requested_customer_email text,
    requested_contact_postal_code text,
    requested_client_ip_hash text,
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
    normalized_email text;
    normalized_ip_hash text;
BEGIN
    normalized_email := lower(btrim(requested_customer_email));
    normalized_ip_hash := NULLIF(btrim(requested_client_ip_hash), '');

    IF normalized_ip_hash IS NOT NULL
       AND normalized_ip_hash !~ '^ip:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'INVALID_CLIENT_IP_HASH' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(
            'active_unpaid_hold_email:' || normalized_email,
            0
        )
    );
    IF normalized_ip_hash IS NOT NULL THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended(
                'active_unpaid_hold_ip:' || normalized_ip_hash,
                0
            )
        );
    END IF;

    IF EXISTS (
        SELECT 1
        FROM app_private.reservations AS reservation
        WHERE reservation.status = 'held'
          AND reservation.payment_status = 'unpaid'
          AND reservation.hold_expires_at > now()
          AND (
              reservation.customer_email = normalized_email
              OR (
                  normalized_ip_hash IS NOT NULL
                  AND reservation.client_ip_hash = normalized_ip_hash
              )
          )
    ) THEN
        RAISE EXCEPTION 'ACTIVE_HOLD_EXISTS' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO created_reservation
    FROM public.create_reservation_hold(
        requested_slot_id,
        requested_tier_type,
        requested_customer_name,
        normalized_email,
        requested_contact_postal_code,
        requested_adult_count,
        requested_child_count,
        requested_vehicle_type,
        requested_invite_jti,
        requested_invite_email
    );

    UPDATE app_private.reservations AS reservation
    SET client_ip_hash = normalized_ip_hash
    WHERE reservation.id = created_reservation.id;

    RETURN QUERY
    SELECT
        created_reservation.id,
        created_reservation.total_cents,
        created_reservation.customer_email,
        created_reservation.tier_type,
        created_reservation.hold_expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
) FROM service_role;
REVOKE ALL ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, text, integer, integer, text, text, text
) FROM service_role;
REVOKE ALL ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, text, text, integer, integer, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, text, text, integer, integer, text, text, text
) TO service_role;

COMMENT ON COLUMN app_private.reservations.client_ip_hash IS
    'Keyed SHA-256 client IP bucket; raw client IPs are never stored.';

NOTIFY pgrst, 'reload schema';

COMMIT;
