-- Adds idempotent confirmation-email delivery after signed payment confirmation.

BEGIN;

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS confirmation_email_claim_token uuid,
    ADD COLUMN IF NOT EXISTS confirmation_email_claimed_at timestamptz,
    ADD COLUMN IF NOT EXISTS confirmation_email_sent_at timestamptz,
    ADD COLUMN IF NOT EXISTS confirmation_email_message_id text;

CREATE INDEX IF NOT EXISTS reservations_confirmation_email_pending
    ON app_private.reservations (created_at)
    WHERE status = 'confirmed'
      AND payment_status = 'paid'
      AND confirmation_email_sent_at IS NULL;

CREATE OR REPLACE FUNCTION app_private.claim_reservation_confirmation_email(
    requested_reservation_id uuid,
    requested_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    reservation app_private.reservations;
BEGIN
    SELECT current_reservation.*
    INTO reservation
    FROM app_private.reservations AS current_reservation
    WHERE current_reservation.id = requested_reservation_id
    FOR UPDATE;

    IF reservation.id IS NULL
       OR reservation.status <> 'confirmed'
       OR reservation.payment_status <> 'paid' THEN
        RETURN jsonb_build_object('status', 'not_ready');
    END IF;

    IF reservation.confirmation_email_sent_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'status', 'sent',
            'message_id', reservation.confirmation_email_message_id
        );
    END IF;

    IF reservation.confirmation_email_claimed_at IS NOT NULL
       AND reservation.confirmation_email_claimed_at
           > now() - interval '5 minutes'
       AND reservation.confirmation_email_claim_token
           IS DISTINCT FROM requested_claim_token THEN
        RETURN jsonb_build_object('status', 'processing');
    END IF;

    UPDATE app_private.reservations
    SET confirmation_email_claim_token = requested_claim_token,
        confirmation_email_claimed_at = now()
    WHERE id = reservation.id;

    RETURN jsonb_build_object(
        'status', 'claimed',
        'reservation', jsonb_build_object(
            'id', reservation.id,
            'customer_name', reservation.customer_name,
            'customer_email', reservation.customer_email,
            'starts_at', reservation.starts_at,
            'experience', reservation.experience,
            'adult_count', reservation.adult_count,
            'child_count', reservation.child_count,
            'total_cents', reservation.total_cents,
            'receipt_url', reservation.square_receipt_url
        )
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.complete_reservation_confirmation_email(
    requested_reservation_id uuid,
    requested_claim_token uuid,
    requested_message_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    affected_rows integer;
BEGIN
    UPDATE app_private.reservations
    SET confirmation_email_sent_at = now(),
        confirmation_email_message_id = requested_message_id,
        confirmation_email_claim_token = NULL,
        confirmation_email_claimed_at = NULL
    WHERE id = requested_reservation_id
      AND confirmation_email_sent_at IS NULL
      AND confirmation_email_claim_token = requested_claim_token;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    RETURN affected_rows = 1 OR EXISTS (
        SELECT 1
        FROM app_private.reservations
        WHERE id = requested_reservation_id
          AND confirmation_email_sent_at IS NOT NULL
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.release_reservation_confirmation_email(
    requested_reservation_id uuid,
    requested_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    affected_rows integer;
BEGIN
    UPDATE app_private.reservations
    SET confirmation_email_claim_token = NULL,
        confirmation_email_claimed_at = NULL
    WHERE id = requested_reservation_id
      AND confirmation_email_sent_at IS NULL
      AND confirmation_email_claim_token = requested_claim_token;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    RETURN affected_rows = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_reservation_confirmation_email(
    requested_reservation_id uuid,
    requested_claim_token uuid
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.claim_reservation_confirmation_email(
    requested_reservation_id,
    requested_claim_token
);
$$;

CREATE OR REPLACE FUNCTION public.complete_reservation_confirmation_email(
    requested_reservation_id uuid,
    requested_claim_token uuid,
    requested_message_id text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.complete_reservation_confirmation_email(
    requested_reservation_id,
    requested_claim_token,
    requested_message_id
);
$$;

CREATE OR REPLACE FUNCTION public.release_reservation_confirmation_email(
    requested_reservation_id uuid,
    requested_claim_token uuid
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.release_reservation_confirmation_email(
    requested_reservation_id,
    requested_claim_token
);
$$;

REVOKE ALL ON FUNCTION app_private.claim_reservation_confirmation_email(
    uuid, uuid
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.complete_reservation_confirmation_email(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.release_reservation_confirmation_email(
    uuid, uuid
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_reservation_confirmation_email(
    uuid, uuid
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_reservation_confirmation_email(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_reservation_confirmation_email(
    uuid, uuid
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_private.claim_reservation_confirmation_email(
    uuid, uuid
) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.complete_reservation_confirmation_email(
    uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.release_reservation_confirmation_email(
    uuid, uuid
) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_reservation_confirmation_email(
    uuid, uuid
) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_reservation_confirmation_email(
    uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_reservation_confirmation_email(
    uuid, uuid
) TO service_role;

COMMIT;
