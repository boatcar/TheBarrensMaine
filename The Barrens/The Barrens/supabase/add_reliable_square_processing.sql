-- Durable Square retry, refund reconciliation, and reservation email delivery.
-- Run after add_reservation_confirmation_email.sql and
-- add_reservation_cancellation_lifecycle.sql.

BEGIN;

CREATE TABLE app_private.reservation_email_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id uuid NOT NULL
        REFERENCES app_private.reservations(id) ON DELETE RESTRICT,
    email_type text NOT NULL CHECK (
        email_type IN ('confirmation', 'refund_completed')
    ),
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    available_at timestamptz NOT NULL DEFAULT now(),
    claim_token uuid,
    claimed_at timestamptz,
    sent_at timestamptz,
    message_id text,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (reservation_id, email_type)
);

CREATE INDEX reservation_email_outbox_pending
    ON app_private.reservation_email_outbox (available_at, created_at)
    WHERE sent_at IS NULL;

ALTER TABLE app_private.reservation_email_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_private.reservation_email_outbox
    FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
    ON app_private.reservation_email_outbox TO service_role;

CREATE OR REPLACE FUNCTION app_private.enqueue_reservation_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF NEW.status = 'confirmed'
       AND NEW.payment_status = 'paid'
       AND NEW.confirmation_email_sent_at IS NULL THEN
        INSERT INTO app_private.reservation_email_outbox (
            reservation_id,
            email_type
        ) VALUES (
            NEW.id,
            'confirmation'
        )
        ON CONFLICT (reservation_id, email_type) DO NOTHING;
    END IF;

    IF NEW.status = 'cancelled'
       AND NEW.payment_status = 'refunded'
       AND (
           TG_OP = 'INSERT'
           OR OLD.status IS DISTINCT FROM 'cancelled'
           OR OLD.payment_status IS DISTINCT FROM 'refunded'
       ) THEN
        INSERT INTO app_private.reservation_email_outbox (
            reservation_id,
            email_type
        ) VALUES (
            NEW.id,
            'refund_completed'
        )
        ON CONFLICT (reservation_id, email_type) DO NOTHING;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS reservations_enqueue_email
    ON app_private.reservations;
CREATE TRIGGER reservations_enqueue_email
AFTER INSERT OR UPDATE OF status, payment_status
ON app_private.reservations
FOR EACH ROW
EXECUTE FUNCTION app_private.enqueue_reservation_email();

CREATE OR REPLACE FUNCTION app_private.claim_reservation_email_delivery(
    requested_claim_token uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    delivery app_private.reservation_email_outbox;
    reservation app_private.reservations;
BEGIN
    SELECT outbox.* INTO delivery
    FROM app_private.reservation_email_outbox AS outbox
    JOIN app_private.reservations AS candidate
      ON candidate.id = outbox.reservation_id
    WHERE outbox.sent_at IS NULL
      AND outbox.available_at <= now()
      AND (
          outbox.claimed_at IS NULL
          OR outbox.claimed_at <= now() - interval '5 minutes'
      )
      AND (
          (
              outbox.email_type = 'confirmation'
              AND candidate.status = 'confirmed'
              AND candidate.payment_status = 'paid'
          )
          OR (
              outbox.email_type = 'refund_completed'
              AND candidate.status = 'cancelled'
              AND candidate.payment_status = 'refunded'
          )
      )
    ORDER BY outbox.available_at, outbox.created_at
    FOR UPDATE OF outbox SKIP LOCKED
    LIMIT 1;

    IF delivery.id IS NULL THEN
        RETURN jsonb_build_object('status', 'empty');
    END IF;

    UPDATE app_private.reservation_email_outbox
    SET claim_token = requested_claim_token,
        claimed_at = now(),
        attempt_count = attempt_count + 1
    WHERE id = delivery.id;

    SELECT current_reservation.* INTO reservation
    FROM app_private.reservations AS current_reservation
    WHERE current_reservation.id = delivery.reservation_id;

    RETURN jsonb_build_object(
        'status', 'claimed',
        'outbox_id', delivery.id,
        'email_type', delivery.email_type,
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

CREATE OR REPLACE FUNCTION app_private.complete_reservation_email_delivery(
    requested_outbox_id uuid,
    requested_claim_token uuid,
    requested_message_id text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    delivery app_private.reservation_email_outbox;
BEGIN
    UPDATE app_private.reservation_email_outbox
    SET sent_at = now(),
        message_id = requested_message_id,
        claim_token = NULL,
        claimed_at = NULL,
        last_error = NULL
    WHERE id = requested_outbox_id
      AND claim_token = requested_claim_token
      AND sent_at IS NULL
    RETURNING * INTO delivery;

    IF delivery.id IS NULL THEN
        RETURN EXISTS (
            SELECT 1
            FROM app_private.reservation_email_outbox
            WHERE id = requested_outbox_id
              AND sent_at IS NOT NULL
        );
    END IF;

    IF delivery.email_type = 'confirmation' THEN
        UPDATE app_private.reservations
        SET confirmation_email_sent_at = now(),
            confirmation_email_message_id = requested_message_id,
            confirmation_email_claim_token = NULL,
            confirmation_email_claimed_at = NULL
        WHERE id = delivery.reservation_id;
    ELSE
        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'reservation.refund_notification_delivered',
            'reservation',
            delivery.reservation_id::text,
            jsonb_build_object(
                'message_id', requested_message_id,
                'recorded_at', now()
            )
        );
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.fail_reservation_email_delivery(
    requested_outbox_id uuid,
    requested_claim_token uuid,
    requested_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    delivery app_private.reservation_email_outbox;
BEGIN
    UPDATE app_private.reservation_email_outbox
    SET available_at = now() + make_interval(
            mins => LEAST(power(2, attempt_count), 60)::integer
        ),
        claim_token = NULL,
        claimed_at = NULL,
        last_error = left(COALESCE(requested_error, 'Unknown error'), 500)
    WHERE id = requested_outbox_id
      AND claim_token = requested_claim_token
      AND sent_at IS NULL
    RETURNING * INTO delivery;

    IF delivery.id IS NOT NULL THEN
        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'reservation.email_delivery_failed',
            'reservation',
            delivery.reservation_id::text,
            jsonb_build_object(
                'email_type', delivery.email_type,
                'attempt_count', delivery.attempt_count,
                'error', delivery.last_error,
                'retry_at', delivery.available_at
            )
        );
    END IF;

    RETURN delivery.id IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_pending_square_refunds()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
        'reservation_id', reservation.id,
        'payment_id', reservation.square_payment_id,
        'refund_id', reservation.square_refund_id
    )
    ORDER BY reservation.cancellation_requested_at
), '[]'::jsonb)
FROM app_private.reservations AS reservation
WHERE reservation.payment_status = 'refund_pending'
  AND reservation.square_payment_id IS NOT NULL
  AND reservation.square_refund_id IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION app_private.claim_square_webhook_event(
    requested_event_id text,
    requested_event_type text,
    requested_object_id text,
    requested_event_created_at timestamptz,
    requested_claim_token uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    claimed_event app_private.processed_webhooks;
BEGIN
    IF requested_event_created_at > now() + interval '5 minutes' THEN
        RETURN 'stale';
    END IF;

    INSERT INTO app_private.processed_webhooks (
        event_id,
        event_type,
        object_id,
        event_created_at,
        claim_token
    ) VALUES (
        requested_event_id,
        requested_event_type,
        requested_object_id,
        requested_event_created_at,
        requested_claim_token
    )
    ON CONFLICT (event_id) DO NOTHING
    RETURNING * INTO claimed_event;

    IF claimed_event.event_id IS NOT NULL THEN
        RETURN 'claimed';
    END IF;

    SELECT * INTO claimed_event
    FROM app_private.processed_webhooks
    WHERE event_id = requested_event_id
    FOR UPDATE;

    IF claimed_event.processed_at IS NOT NULL THEN
        RETURN 'completed';
    END IF;
    IF claimed_event.received_at > now() - interval '5 minutes' THEN
        RETURN 'processing';
    END IF;

    UPDATE app_private.processed_webhooks
    SET received_at = now(),
        attempt_count = attempt_count + 1,
        claim_token = requested_claim_token
    WHERE event_id = requested_event_id;
    RETURN 'claimed';
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_reservation_email_delivery(
    requested_claim_token uuid
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.claim_reservation_email_delivery(requested_claim_token);
$$;

CREATE OR REPLACE FUNCTION public.complete_reservation_email_delivery(
    requested_outbox_id uuid,
    requested_claim_token uuid,
    requested_message_id text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.complete_reservation_email_delivery(
    requested_outbox_id,
    requested_claim_token,
    requested_message_id
);
$$;

CREATE OR REPLACE FUNCTION public.fail_reservation_email_delivery(
    requested_outbox_id uuid,
    requested_claim_token uuid,
    requested_error text
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.fail_reservation_email_delivery(
    requested_outbox_id,
    requested_claim_token,
    requested_error
);
$$;

CREATE OR REPLACE FUNCTION public.get_pending_square_refunds()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$ SELECT app_private.get_pending_square_refunds(); $$;

REVOKE ALL ON FUNCTION app_private.enqueue_reservation_email()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.claim_reservation_email_delivery(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.complete_reservation_email_delivery(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.fail_reservation_email_delivery(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.get_pending_square_refunds()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_reservation_email_delivery(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_reservation_email_delivery(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_reservation_email_delivery(
    uuid, uuid, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_pending_square_refunds()
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_private.claim_reservation_email_delivery(uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION app_private.complete_reservation_email_delivery(
    uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.fail_reservation_email_delivery(
    uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.get_pending_square_refunds()
    TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_reservation_email_delivery(uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_reservation_email_delivery(
    uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_reservation_email_delivery(
    uuid, uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_pending_square_refunds()
    TO service_role;

COMMIT;
