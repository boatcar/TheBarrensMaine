BEGIN;

ALTER TABLE public.reservations
    DROP CONSTRAINT IF EXISTS reservations_payment_status_check;

DO $$
DECLARE
    constraint_to_replace text;
BEGIN
        SELECT check_constraint.constraint_name INTO constraint_to_replace
        FROM information_schema.check_constraints AS check_constraint
        JOIN information_schema.table_constraints AS table_constraint
            ON table_constraint.constraint_schema = check_constraint.constraint_schema
         AND table_constraint.constraint_name = check_constraint.constraint_name
        WHERE table_constraint.table_schema = 'public'
            AND table_constraint.table_name = 'reservations'
            AND check_constraint.check_clause ILIKE '%status%confirmed%payment_status%paid%'
    LIMIT 1;

    IF constraint_to_replace IS NOT NULL THEN
        EXECUTE format(
            'ALTER TABLE public.reservations DROP CONSTRAINT %I',
            constraint_to_replace
        );
    END IF;
END;
$$;

ALTER TABLE public.reservations
    ADD CONSTRAINT reservations_payment_status_check CHECK (
        payment_status IN (
            'unpaid',
            'paid',
            'refund_pending',
            'partially_refunded',
            'refunded'
        )
    ),
    ADD CONSTRAINT reservations_confirmed_payment_state CHECK (
        status <> 'confirmed'
        OR payment_status IN (
            'paid',
            'refund_pending',
            'partially_refunded'
        )
    ),
    ADD COLUMN IF NOT EXISTS square_payment_updated_at timestamptz,
    ADD COLUMN IF NOT EXISTS square_refund_id text,
    ADD COLUMN IF NOT EXISTS square_refund_updated_at timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS reservations_square_refund_id_unique
    ON public.reservations (square_refund_id)
    WHERE square_refund_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.square_webhook_events (
    event_id text PRIMARY KEY,
    event_type text NOT NULL,
    object_id text,
    received_at timestamptz NOT NULL DEFAULT now(),
    attempt_count integer NOT NULL DEFAULT 1,
    claim_token uuid NOT NULL,
    processed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.square_refunds (
    refund_id text PRIMARY KEY,
    payment_id text NOT NULL,
    status text NOT NULL,
    amount_cents bigint NOT NULL CHECK (amount_cents > 0),
    updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS square_refunds_payment_id
    ON public.square_refunds (payment_id);

CREATE OR REPLACE FUNCTION public.claim_square_webhook_event(
    requested_event_id text,
    requested_event_type text,
    requested_object_id text,
    requested_claim_token uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    claimed_event public.square_webhook_events;
BEGIN
    INSERT INTO public.square_webhook_events (
        event_id,
        event_type,
        object_id,
        claim_token
    ) VALUES (
        requested_event_id,
        requested_event_type,
        requested_object_id,
        requested_claim_token
    )
    ON CONFLICT (event_id) DO NOTHING
    RETURNING * INTO claimed_event;

    IF claimed_event.event_id IS NOT NULL THEN
        RETURN 'claimed';
    END IF;

    SELECT * INTO claimed_event
    FROM public.square_webhook_events
    WHERE event_id = requested_event_id
    FOR UPDATE;

    IF claimed_event.processed_at IS NOT NULL THEN
        RETURN 'completed';
    END IF;

    IF claimed_event.received_at > now() - interval '5 minutes' THEN
        RETURN 'processing';
    END IF;

    UPDATE public.square_webhook_events
    SET
        event_type = requested_event_type,
        object_id = requested_object_id,
        received_at = now(),
        attempt_count = attempt_count + 1,
        claim_token = requested_claim_token
    WHERE event_id = requested_event_id;

    RETURN 'claimed';
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_square_webhook_event(
    requested_event_id text,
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
    UPDATE public.square_webhook_events
    SET processed_at = now()
    WHERE event_id = requested_event_id
      AND claim_token = requested_claim_token
      AND processed_at IS NULL;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    RETURN affected_rows = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_square_webhook_event(
    requested_event_id text,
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
    DELETE FROM public.square_webhook_events
    WHERE event_id = requested_event_id
      AND claim_token = requested_claim_token
      AND processed_at IS NULL;

    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    RETURN affected_rows = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_square_payment(
    requested_reservation_id uuid,
    requested_payment_id text,
    requested_payment_status text,
    requested_receipt_url text,
    requested_updated_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    current_reservation public.reservations;
BEGIN
    SELECT *
    INTO current_reservation
    FROM public.reservations
    WHERE id = requested_reservation_id
       OR square_payment_id = requested_payment_id
    ORDER BY (id = requested_reservation_id) DESC
    LIMIT 1
    FOR UPDATE;

    IF current_reservation.id IS NULL THEN
        RETURN false;
    END IF;

    IF current_reservation.square_payment_id IS NOT NULL
       AND current_reservation.square_payment_id <> requested_payment_id THEN
        RETURN false;
    END IF;

    IF current_reservation.square_payment_updated_at IS NOT NULL
       AND current_reservation.square_payment_updated_at >= requested_updated_at THEN
        RETURN true;
    END IF;

    UPDATE public.reservations
    SET
        square_payment_id = requested_payment_id,
        square_receipt_url = COALESCE(
            requested_receipt_url,
            square_receipt_url
        ),
        square_payment_updated_at = requested_updated_at,
        status = CASE
            WHEN requested_payment_status = 'COMPLETED'
                 AND payment_status NOT IN (
                     'refund_pending',
                     'partially_refunded',
                     'refunded'
                 ) THEN 'confirmed'
            WHEN requested_payment_status = 'FAILED'
                 AND payment_status = 'unpaid' THEN 'payment_issue'
            WHEN requested_payment_status = 'CANCELED'
                 AND payment_status = 'unpaid' THEN 'cancelled'
            ELSE status
        END,
        payment_status = CASE
            WHEN requested_payment_status = 'COMPLETED'
                 AND payment_status NOT IN (
                     'refund_pending',
                     'partially_refunded',
                     'refunded'
                 ) THEN 'paid'
            ELSE payment_status
        END,
        hold_expires_at = CASE
            WHEN requested_payment_status IN ('COMPLETED', 'FAILED', 'CANCELED')
                THEN NULL
            ELSE hold_expires_at
        END
    WHERE id = current_reservation.id;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_square_refund(
    requested_payment_id text,
    requested_refund_id text,
    requested_refund_status text,
    requested_refund_amount bigint,
    requested_updated_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    current_reservation public.reservations;
    completed_refund_total bigint;
    has_pending_refund boolean;
BEGIN
    SELECT *
    INTO current_reservation
    FROM public.reservations
    WHERE square_payment_id = requested_payment_id
    FOR UPDATE;

    IF current_reservation.id IS NULL THEN
        RETURN false;
    END IF;

    INSERT INTO public.square_refunds (
        refund_id,
        payment_id,
        status,
        amount_cents,
        updated_at
    ) VALUES (
        requested_refund_id,
        requested_payment_id,
        requested_refund_status,
        requested_refund_amount,
        requested_updated_at
    )
    ON CONFLICT (refund_id) DO UPDATE
    SET
        payment_id = EXCLUDED.payment_id,
        status = EXCLUDED.status,
        amount_cents = EXCLUDED.amount_cents,
        updated_at = EXCLUDED.updated_at
    WHERE public.square_refunds.updated_at < EXCLUDED.updated_at;

    SELECT
        COALESCE(sum(amount_cents) FILTER (WHERE status = 'COMPLETED'), 0),
        COALESCE(bool_or(status = 'PENDING'), false)
    INTO completed_refund_total, has_pending_refund
    FROM public.square_refunds
    WHERE payment_id = requested_payment_id;

    UPDATE public.reservations
    SET
        square_refund_id = CASE
            WHEN square_refund_updated_at IS NULL
                 OR requested_updated_at > square_refund_updated_at
                 OR (
                     requested_updated_at = square_refund_updated_at
                     AND requested_refund_id > COALESCE(square_refund_id, '')
                 )
                THEN requested_refund_id
            ELSE square_refund_id
        END,
        square_refund_updated_at = GREATEST(
            COALESCE(square_refund_updated_at, '-infinity'::timestamptz),
            requested_updated_at
        ),
        status = CASE
            WHEN completed_refund_total >= total_cents
                THEN 'cancelled'
            ELSE 'confirmed'
        END,
        payment_status = CASE
            WHEN completed_refund_total >= total_cents
                THEN 'refunded'
            WHEN has_pending_refund
                THEN 'refund_pending'
            WHEN completed_refund_total > 0
                THEN 'partially_refunded'
            ELSE 'paid'
        END,
        hold_expires_at = CASE
            WHEN completed_refund_total >= total_cents
                THEN NULL
            ELSE hold_expires_at
        END
    WHERE id = current_reservation.id;

    RETURN true;
END;
$$;

ALTER TABLE public.square_webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.square_refunds ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.square_webhook_events, public.square_refunds
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.square_webhook_events, public.square_refunds
    TO service_role;

REVOKE ALL ON FUNCTION public.claim_square_webhook_event(text, text, text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_square_webhook_event(text, text, text, uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.complete_square_webhook_event(text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_square_webhook_event(text, uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.release_square_webhook_event(text, uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_square_webhook_event(text, uuid)
    TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_square_payment(
    uuid, text, text, text, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_square_payment(
    uuid, text, text, text, timestamptz
) TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_square_refund(
    text, text, text, bigint, timestamptz
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_square_refund(
    text, text, text, bigint, timestamptz
) TO service_role;

COMMIT;