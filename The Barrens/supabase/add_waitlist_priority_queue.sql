-- Ordered waitlist queue for offered (relinquished) spots.
--
-- When a guest offers their spot, the earliest matching waitlist entry gets
-- an exclusive claim window of up to 24 hours. The window is locked to that
-- person's email: nobody else can see or book the spot. If they book, forfeit
-- or let the window lapse, the next entry in the queue is notified. Once the
-- queue is exhausted (or fewer than 12 hours remain before the booking
-- cutoff of 24 hours before the wave), the spot opens first-come,
-- first-served until the wave starts.

CREATE TABLE IF NOT EXISTS app_private.waitlist_claims (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    offer_reservation_id uuid NOT NULL
        REFERENCES app_private.reservations(id) ON DELETE CASCADE,
    waitlist_id uuid,
    email text NOT NULL,
    token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'forfeited', 'expired', 'claimed')),
    notified_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    emailed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app_private.waitlist_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app_private.waitlist_claims FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS waitlist_claims_offer
ON app_private.waitlist_claims (offer_reservation_id, status);

CREATE OR REPLACE FUNCTION app_private.waitlist_exclusive_hours()
RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 24; $$;

CREATE OR REPLACE FUNCTION app_private.waitlist_min_window_hours()
RETURNS integer LANGUAGE sql IMMUTABLE AS $$ SELECT 12; $$;

-- Active, unexpired claim for the current offer on a slot.
CREATE OR REPLACE FUNCTION app_private.active_waitlist_claim(p_slot_id uuid)
RETURNS app_private.waitlist_claims
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT claim.*
FROM app_private.waitlist_claims AS claim
JOIN app_private.reservations AS offer ON offer.id = claim.offer_reservation_id
WHERE offer.slot_id = p_slot_id
  AND offer.status = 'offered_to_waitlist'
  AND claim.status = 'active'
  AND claim.expires_at > now()
  AND claim.created_at >= offer.offered_to_waitlist_at
ORDER BY claim.created_at DESC
LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION app_private.waitlist_slot_locked(p_slot_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT (app_private.active_waitlist_claim(p_slot_id)).id IS NOT NULL;
$$;

-- True when an active claim exists for someone other than this email.
CREATE OR REPLACE FUNCTION app_private.waitlist_lock_blocks(
    p_offer_id uuid,
    p_email text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT EXISTS (
    SELECT 1
    FROM app_private.waitlist_claims AS claim
    JOIN app_private.reservations AS offer
      ON offer.id = claim.offer_reservation_id
    WHERE claim.offer_reservation_id = p_offer_id
      AND offer.status = 'offered_to_waitlist'
      AND claim.status = 'active'
      AND claim.expires_at > now()
      AND claim.created_at >= offer.offered_to_waitlist_at
      AND lower(btrim(claim.email)) <> lower(btrim(p_email))
);
$$;

-- Expire stale claims for one offer and, if nobody holds the lock, notify
-- the next entry in the queue. Returns the new claim id (or NULL).
CREATE OR REPLACE FUNCTION app_private.advance_waitlist_queue(
    p_offer_id uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    offer app_private.reservations;
    slot app_private.reservation_slots;
    deadline timestamptz;
    remaining interval;
    entry public.waitlist;
    window_length interval;
    new_claim_id uuid;
BEGIN
    SELECT * INTO offer
    FROM app_private.reservations
    WHERE id = p_offer_id
    FOR UPDATE;

    IF offer.id IS NULL OR offer.status <> 'offered_to_waitlist' THEN
        RETURN NULL;
    END IF;

    SELECT * INTO slot FROM app_private.reservation_slots WHERE id = offer.slot_id;
    IF slot.wave_starts_at <= now() THEN
        RETURN NULL;
    END IF;

    UPDATE app_private.waitlist_claims
    SET status = 'expired'
    WHERE offer_reservation_id = offer.id
      AND status = 'active'
      AND expires_at <= now();

    IF EXISTS (
        SELECT 1
        FROM app_private.waitlist_claims
        WHERE offer_reservation_id = offer.id
          AND status = 'active'
          AND created_at >= offer.offered_to_waitlist_at
    ) THEN
        RETURN NULL;
    END IF;

    -- A guest already checking out is not interrupted.
    IF EXISTS (
        SELECT 1
        FROM app_private.reservations AS hold
        WHERE hold.replaces_reservation_id = offer.id
          AND hold.status = 'held'
          AND hold.hold_expires_at > now()
    ) THEN
        RETURN NULL;
    END IF;

    deadline := slot.wave_starts_at
        - make_interval(hours => app_private.transfer_cutoff_hours());
    remaining := deadline - now();
    IF remaining < make_interval(hours => app_private.waitlist_min_window_hours()) THEN
        RETURN NULL;
    END IF;

    SELECT waiting.* INTO entry
    FROM public.waitlist AS waiting
    WHERE waiting.pass_type = offer.experience
      AND waiting.target_date =
          (slot.wave_starts_at AT TIME ZONE 'America/New_York')::date
      AND (
          waiting.wave_time IS NULL
          OR waiting.wave_time =
             (slot.wave_starts_at AT TIME ZONE 'America/New_York')::time
      )
      AND lower(btrim(waiting.email)) <> lower(btrim(offer.customer_email))
      AND NOT EXISTS (
          SELECT 1
          FROM app_private.waitlist_claims AS prior
          WHERE prior.offer_reservation_id = offer.id
            AND prior.created_at >= offer.offered_to_waitlist_at
            AND lower(btrim(prior.email)) = lower(btrim(waiting.email))
      )
    ORDER BY waiting.created_at, waiting.id
    LIMIT 1;

    IF entry.id IS NULL THEN
        RETURN NULL;
    END IF;

    window_length := LEAST(
        make_interval(hours => app_private.waitlist_exclusive_hours()),
        remaining
    );

    INSERT INTO app_private.waitlist_claims (
        offer_reservation_id, waitlist_id, email, expires_at
    ) VALUES (
        offer.id, entry.id, lower(btrim(entry.email)), now() + window_length
    )
    RETURNING id INTO new_claim_id;

    UPDATE public.waitlist SET notified_at = now() WHERE id = entry.id;

    RETURN new_claim_id;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.advance_all_waitlist_queues()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    offer_id uuid;
    advanced integer := 0;
BEGIN
    FOR offer_id IN
        SELECT reservation.id
        FROM app_private.reservations AS reservation
        JOIN app_private.reservation_slots AS slot
          ON slot.id = reservation.slot_id
        WHERE reservation.status = 'offered_to_waitlist'
          AND slot.wave_starts_at > now()
    LOOP
        IF app_private.advance_waitlist_queue(offer_id) IS NOT NULL THEN
            advanced := advanced + 1;
        END IF;
    END LOOP;
    RETURN advanced;
END;
$$;

-- Claims that still need their notification email.
CREATE OR REPLACE FUNCTION app_private.get_pending_waitlist_claim_emails()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
        'claim_id', claim.id,
        'token', claim.token,
        'email', claim.email,
        'name', waiting.name,
        'experience', offer.experience,
        'wave_starts_at', slot.wave_starts_at,
        'expires_at', claim.expires_at
    )
    ORDER BY claim.created_at
), '[]'::jsonb)
FROM app_private.waitlist_claims AS claim
JOIN app_private.reservations AS offer ON offer.id = claim.offer_reservation_id
JOIN app_private.reservation_slots AS slot ON slot.id = offer.slot_id
LEFT JOIN public.waitlist AS waiting ON waiting.id = claim.waitlist_id
WHERE claim.status = 'active'
  AND claim.emailed_at IS NULL
  AND claim.expires_at > now()
  AND offer.status = 'offered_to_waitlist';
$$;

CREATE OR REPLACE FUNCTION app_private.mark_waitlist_claim_emailed(p_claim_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
UPDATE app_private.waitlist_claims
SET emailed_at = now()
WHERE id = p_claim_id AND emailed_at IS NULL;
$$;

-- Display data for the claim page and booking page.
CREATE OR REPLACE FUNCTION app_private.get_waitlist_claim(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    claim app_private.waitlist_claims;
    offer app_private.reservations;
    slot app_private.reservation_slots;
BEGIN
    BEGIN
        SELECT * INTO claim
        FROM app_private.waitlist_claims
        WHERE token = p_token::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RETURN NULL;
    END;
    IF claim.id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT * INTO offer
    FROM app_private.reservations WHERE id = claim.offer_reservation_id;
    SELECT * INTO slot
    FROM app_private.reservation_slots WHERE id = offer.slot_id;

    RETURN jsonb_build_object(
        'active',
            claim.status = 'active' AND claim.expires_at > now()
            AND offer.status = 'offered_to_waitlist'
            AND slot.wave_starts_at > now(),
        'claim_status', claim.status,
        'slot_id', slot.id,
        'starts_at', slot.starts_at,
        'wave_starts_at', slot.wave_starts_at,
        'experience', slot.experience,
        'expires_at', claim.expires_at
    );
END;
$$;

-- Forfeit moves the queue along immediately.
CREATE OR REPLACE FUNCTION app_private.forfeit_waitlist_claim(p_token text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    claim app_private.waitlist_claims;
BEGIN
    BEGIN
        SELECT * INTO claim
        FROM app_private.waitlist_claims
        WHERE token = p_token::uuid
        FOR UPDATE;
    EXCEPTION WHEN invalid_text_representation THEN
        RETURN false;
    END;
    IF claim.id IS NULL OR claim.status <> 'active' THEN
        RETURN false;
    END IF;

    UPDATE app_private.waitlist_claims
    SET status = 'forfeited'
    WHERE id = claim.id;

    PERFORM app_private.advance_waitlist_queue(claim.offer_reservation_id);
    RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- Public wrappers (service_role only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.advance_waitlist_queue(p_offer_id uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.advance_waitlist_queue($1); $$;

CREATE OR REPLACE FUNCTION public.advance_all_waitlist_queues()
RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.advance_all_waitlist_queues(); $$;

CREATE OR REPLACE FUNCTION public.get_pending_waitlist_claim_emails()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.get_pending_waitlist_claim_emails(); $$;

CREATE OR REPLACE FUNCTION public.mark_waitlist_claim_emailed(p_claim_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.mark_waitlist_claim_emailed($1); $$;

CREATE OR REPLACE FUNCTION public.get_waitlist_claim(p_token text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.get_waitlist_claim($1); $$;

CREATE OR REPLACE FUNCTION public.forfeit_waitlist_claim(p_token text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.forfeit_waitlist_claim($1); $$;

REVOKE ALL ON FUNCTION public.advance_waitlist_queue(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.advance_all_waitlist_queues()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_pending_waitlist_claim_emails()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_waitlist_claim_emailed(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_waitlist_claim(text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.forfeit_waitlist_claim(text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.advance_waitlist_queue(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.advance_all_waitlist_queues() TO service_role;
GRANT EXECUTE ON FUNCTION public.get_pending_waitlist_claim_emails() TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_waitlist_claim_emailed(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_waitlist_claim(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.forfeit_waitlist_claim(text) TO service_role;

REVOKE ALL ON FUNCTION app_private.waitlist_slot_locked(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.waitlist_lock_blocks(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.active_waitlist_claim(uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Enforce the lock: patch existing availability and hold functions in place
-- so everything else in them stays exactly as deployed.
-- ---------------------------------------------------------------------------

DO $patch$
DECLARE
    availability_def text;
    hold_def text;
    hold_oid oid;
BEGIN
    availability_def := pg_get_functiondef('app_private.get_availability()'::regprocedure);
    IF position('waitlist_slot_locked' IN availability_def) = 0 THEN
        availability_def := replace(
            availability_def,
            'WHERE released.slot_id = slot.id',
            'WHERE released.slot_id = slot.id AND NOT app_private.waitlist_slot_locked(released.slot_id)'
        );
        IF position('waitlist_slot_locked' IN availability_def) = 0 THEN
            RAISE EXCEPTION 'get_availability patch anchor not found';
        END IF;
        EXECUTE availability_def;
    END IF;

    SELECT p.oid INTO hold_oid
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'app_private' AND p.proname = 'create_reservation_hold';
    hold_def := pg_get_functiondef(hold_oid);
    IF position('waitlist_lock_blocks' IN hold_def) = 0 THEN
        hold_def := replace(
            hold_def,
            'IF offered.id IS NOT NULL AND offered.tier_type IS DISTINCT FROM (',
            'IF offered.id IS NOT NULL AND app_private.waitlist_lock_blocks(offered.id, requested_customer_email) THEN
        RAISE EXCEPTION ''SLOT_UNAVAILABLE'' USING ERRCODE = ''P0001'';
    END IF;
    IF offered.id IS NOT NULL AND offered.tier_type IS DISTINCT FROM ('
        );
        IF position('waitlist_lock_blocks' IN hold_def) = 0 THEN
            RAISE EXCEPTION 'create_reservation_hold patch anchor not found';
        END IF;
        EXECUTE hold_def;
    END IF;
END
$patch$;
