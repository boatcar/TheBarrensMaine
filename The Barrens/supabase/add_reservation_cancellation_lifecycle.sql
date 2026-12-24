-- Secure guest and staff cancellation/refund lifecycle.
-- Run after add_admin_rescheduling.sql and add_square_webhook_reconciliation.sql.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS manage_token_hash bytea,
    ADD COLUMN IF NOT EXISTS cancellation_requested_at timestamptz,
    ADD COLUMN IF NOT EXISTS cancellation_reason text,
    ADD COLUMN IF NOT EXISTS cancellation_actor_type text,
    ADD COLUMN IF NOT EXISTS cancellation_actor_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS reservations_manage_token_hash_unique
    ON app_private.reservations (manage_token_hash)
    WHERE manage_token_hash IS NOT NULL;

CREATE OR REPLACE FUNCTION app_private.set_reservation_manage_token(
    requested_reservation_id uuid,
    requested_manage_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF requested_reservation_id IS NULL
       OR char_length(requested_manage_token) NOT BETWEEN 32 AND 256 THEN
        RETURN false;
    END IF;

    UPDATE app_private.reservations
    SET manage_token_hash = extensions.digest(
        requested_manage_token,
        'sha256'
    )
    WHERE id = requested_reservation_id
      AND status = 'confirmed';

    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_managed_reservation(
    requested_manage_token text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT jsonb_build_object(
    'id', reservation.id,
    'starts_at', reservation.starts_at,
    'experience', reservation.experience,
    'tier_type', reservation.tier_type,
    'adult_count', reservation.adult_count,
    'child_count', reservation.child_count,
    'total_cents', reservation.total_cents,
    'status', reservation.status,
    'payment_status', reservation.payment_status,
    'refund_eligible',
        reservation.status = 'confirmed'
        AND reservation.payment_status = 'paid'
        AND reservation.starts_at > now() + interval '72 hours',
    'refund_deadline', reservation.starts_at - interval '72 hours'
)
FROM app_private.reservations AS reservation
WHERE reservation.manage_token_hash = extensions.digest(
    requested_manage_token,
    'sha256'
)
LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app_private.begin_reservation_refund(
    requested_reservation_id uuid,
    requested_manage_token text DEFAULT NULL,
    requested_actor_id uuid DEFAULT NULL,
    requested_actor_type text DEFAULT 'guest',
    requested_reason text DEFAULT 'guest_cancellation'
)
RETURNS TABLE (
    reservation_id uuid,
    square_payment_id text,
    amount_cents integer,
    customer_name text,
    customer_email text,
    starts_at timestamptz,
    already_requested boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    target app_private.reservations;
    normalized_actor_type text := btrim(requested_actor_type);
    normalized_reason text := btrim(requested_reason);
BEGIN
    IF requested_reservation_id IS NULL
       OR normalized_actor_type NOT IN ('guest', 'staff', 'weather')
       OR normalized_reason IS NULL
       OR char_length(normalized_reason) NOT BETWEEN 1 AND 200 THEN
        RAISE EXCEPTION 'INVALID_CANCELLATION_REQUEST' USING ERRCODE = 'P0001';
    END IF;

    SELECT reservation.* INTO target
    FROM app_private.reservations AS reservation
    WHERE reservation.id = requested_reservation_id
    FOR UPDATE;

    IF target.id IS NULL THEN
        RAISE EXCEPTION 'RESERVATION_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;
    IF normalized_actor_type = 'guest' AND (
        requested_manage_token IS NULL
        OR target.manage_token_hash IS DISTINCT FROM extensions.digest(
            requested_manage_token,
            'sha256'
        )
    ) THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;
    IF normalized_actor_type <> 'guest' AND requested_actor_id IS NULL THEN
        RAISE EXCEPTION 'ACTOR_REQUIRED' USING ERRCODE = 'P0001';
    END IF;
    IF normalized_actor_type = 'guest'
       AND target.starts_at <= now() + interval '72 hours' THEN
        RAISE EXCEPTION 'REFUND_WINDOW_CLOSED' USING ERRCODE = 'P0001';
    END IF;
    IF target.status <> 'confirmed'
       OR target.payment_status NOT IN ('paid', 'refund_pending') THEN
        RAISE EXCEPTION 'RESERVATION_NOT_REFUNDABLE' USING ERRCODE = 'P0001';
    END IF;
    IF target.square_payment_id IS NULL THEN
        RAISE EXCEPTION 'PAYMENT_NOT_FOUND' USING ERRCODE = 'P0001';
    END IF;

    IF target.payment_status = 'paid' THEN
        UPDATE app_private.reservations
        SET payment_status = 'refund_pending',
            cancellation_requested_at = now(),
            cancellation_reason = normalized_reason,
            cancellation_actor_type = normalized_actor_type,
            cancellation_actor_id = requested_actor_id
        WHERE id = target.id;

        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'reservation.refund_requested',
            'reservation',
            target.id::text,
            jsonb_build_object(
                'reason', normalized_reason,
                'actor_type', normalized_actor_type,
                'actor_id', requested_actor_id,
                'amount_cents', target.total_cents,
                'requested_at', now()
            )
        );
    END IF;

    RETURN QUERY SELECT
        target.id,
        target.square_payment_id,
        target.total_cents,
        target.customer_name,
        target.customer_email,
        target.starts_at,
        target.payment_status = 'refund_pending';
END;
$$;

CREATE OR REPLACE FUNCTION app_private.release_reservation_refund_request(
    requested_reservation_id uuid,
    requested_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    UPDATE app_private.reservations
    SET payment_status = 'paid'
    WHERE id = requested_reservation_id
      AND status = 'confirmed'
      AND payment_status = 'refund_pending'
      AND square_refund_id IS NULL;

    IF FOUND THEN
        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'reservation.refund_request_failed',
            'reservation',
            requested_reservation_id::text,
            jsonb_build_object(
                'error', left(COALESCE(requested_error, 'Unknown error'), 500),
                'failed_at', now()
            )
        );
    END IF;
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.record_refund_notification(
    requested_reservation_id uuid,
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
        'reservation.refund_notification_' || requested_status,
        'reservation',
        requested_reservation_id::text,
        jsonb_build_object(
            'message_id', requested_message_id,
            'error', requested_error,
            'recorded_at', now()
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_refund_completion(
    requested_payment_id text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT jsonb_build_object(
    'reservation_id', reservation.id,
    'customer_name', reservation.customer_name,
    'customer_email', reservation.customer_email,
    'starts_at', reservation.starts_at,
    'total_cents', reservation.total_cents,
    'square_refund_id', reservation.square_refund_id
)
FROM app_private.reservations AS reservation
WHERE reservation.square_payment_id = requested_payment_id
  AND reservation.status = 'cancelled'
  AND reservation.payment_status = 'refunded'
LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.set_reservation_manage_token(
    requested_reservation_id uuid,
    requested_manage_token text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app_private.set_reservation_manage_token($1, $2); $$;

CREATE OR REPLACE FUNCTION public.get_managed_reservation(
    requested_manage_token text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app_private.get_managed_reservation($1); $$;

CREATE OR REPLACE FUNCTION public.begin_reservation_refund(
    requested_reservation_id uuid,
    requested_manage_token text DEFAULT NULL,
    requested_actor_id uuid DEFAULT NULL,
    requested_actor_type text DEFAULT 'guest',
    requested_reason text DEFAULT 'guest_cancellation'
)
RETURNS TABLE (
    reservation_id uuid,
    square_payment_id text,
    amount_cents integer,
    customer_name text,
    customer_email text,
    starts_at timestamptz,
    already_requested boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT * FROM app_private.begin_reservation_refund($1, $2, $3, $4, $5);
$$;

CREATE OR REPLACE FUNCTION public.release_reservation_refund_request(
    requested_reservation_id uuid,
    requested_error text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app_private.release_reservation_refund_request($1, $2); $$;

CREATE OR REPLACE FUNCTION public.record_refund_notification(
    requested_reservation_id uuid,
    requested_status text,
    requested_message_id text DEFAULT NULL,
    requested_error text DEFAULT NULL
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app_private.record_refund_notification($1, $2, $3, $4); $$;

CREATE OR REPLACE FUNCTION public.get_refund_completion(
    requested_payment_id text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app_private.get_refund_completion($1); $$;

REVOKE ALL ON FUNCTION public.set_reservation_manage_token(uuid, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_managed_reservation(text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_reservation_refund(
    uuid, text, uuid, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_reservation_refund_request(uuid, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_refund_notification(
    uuid, text, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_refund_completion(text)
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.set_reservation_manage_token(uuid, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.get_managed_reservation(text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_reservation_refund(
    uuid, text, uuid, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_reservation_refund_request(uuid, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.record_refund_notification(
    uuid, text, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_refund_completion(text)
    TO service_role;

COMMIT;
