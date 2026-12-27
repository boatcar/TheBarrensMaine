-- Numbered Private Barrens Passes (01/20 ... 20/20), matching the linocut
-- print each guest receives. A number is assigned when a private reservation
-- is confirmed (paid). A waitlist claimant inherits the number of the pass
-- they replace. Numbers of cancelled or refunded passes return to the pool.

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS pass_number smallint
    CHECK (pass_number BETWEEN 1 AND 20);

CREATE UNIQUE INDEX IF NOT EXISTS reservations_pass_number_active
    ON app_private.reservations (pass_number)
    WHERE pass_number IS NOT NULL
      AND status IN ('confirmed', 'offered_to_waitlist');

CREATE OR REPLACE FUNCTION app_private.assign_private_pass_number()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
    inherited smallint;
BEGIN
    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('private_pass_number', 0)
    );

    IF NEW.replaces_reservation_id IS NOT NULL THEN
        SELECT original.pass_number INTO inherited
        FROM app_private.reservations AS original
        WHERE original.id = NEW.replaces_reservation_id;

        IF inherited IS NOT NULL THEN
            UPDATE app_private.reservations
            SET pass_number = NULL
            WHERE id = NEW.replaces_reservation_id;
            NEW.pass_number := inherited;
            RETURN NEW;
        END IF;
    END IF;

    SELECT candidate.n::smallint INTO NEW.pass_number
    FROM pg_catalog.generate_series(1, 20) AS candidate(n)
    WHERE NOT EXISTS (
        SELECT 1
        FROM app_private.reservations AS taken
        WHERE taken.pass_number = candidate.n
          AND taken.status IN ('confirmed', 'offered_to_waitlist')
    )
    ORDER BY candidate.n
    LIMIT 1;

    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS reservations_assign_pass_number
    ON app_private.reservations;
CREATE TRIGGER reservations_assign_pass_number
    BEFORE INSERT OR UPDATE OF status ON app_private.reservations
    FOR EACH ROW
    WHEN (
        NEW.status = 'confirmed'
        AND NEW.pass_number IS NULL
        AND NEW.tier_type IN ('private_standard', 'private_presale')
    )
    EXECUTE FUNCTION app_private.assign_private_pass_number();

-- Number existing private passes in purchase order.
WITH ranked AS (
    SELECT id,
           row_number() OVER (ORDER BY created_at, id) AS n
    FROM app_private.reservations
    WHERE status IN ('confirmed', 'offered_to_waitlist')
      AND tier_type IN ('private_standard', 'private_presale')
      AND pass_number IS NULL
)
UPDATE app_private.reservations AS reservation
SET pass_number = ranked.n
FROM ranked
WHERE reservation.id = ranked.id
  AND ranked.n <= 20;

CREATE OR REPLACE FUNCTION public.get_reservation_availability()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
SELECT app_private.get_availability() || jsonb_build_object(
    'privatePresaleLimit', 20,
    'privatePresaleClaimed', (
        SELECT least(20, count(*))
        FROM app_private.reservations
        WHERE tier_type = 'private_presale'
          AND (
              status = 'confirmed'
              OR (status = 'held' AND hold_expires_at > now())
          )
    ),
    'nextPrivatePassNumber', (
        SELECT candidate.n
        FROM pg_catalog.generate_series(1, 20) AS candidate(n)
        WHERE NOT EXISTS (
            SELECT 1
            FROM app_private.reservations AS taken
            WHERE taken.pass_number = candidate.n
              AND taken.status IN ('confirmed', 'offered_to_waitlist')
        )
        ORDER BY candidate.n
        LIMIT 1
    )
);
$function$;

CREATE OR REPLACE FUNCTION public.get_reservation_pass_number(
    requested_reservation_id uuid
)
RETURNS smallint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
SELECT pass_number
FROM app_private.reservations
WHERE id = requested_reservation_id
  AND status = 'confirmed';
$function$;

REVOKE ALL ON FUNCTION public.get_reservation_pass_number(uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_reservation_pass_number(uuid)
    TO service_role;

CREATE OR REPLACE FUNCTION app_private.claim_reservation_email_delivery(requested_claim_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
            'receipt_url', reservation.square_receipt_url,
            'pass_number', reservation.pass_number
        )
    );
END;
$function$;
