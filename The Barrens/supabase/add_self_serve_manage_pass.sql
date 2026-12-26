-- Self-serve "Manage My Pass": transfer to a friend, offer spot to waitlist
-- (auto-refund on claim), and Standard 72-hour refund eligibility rules.
-- Run after add_reservation_cancellation_lifecycle.sql,
-- add_standard_booked_waves_availability.sql and add_upick_alerts.sql.
-- Reservations live in app_private.reservations; a checkout hold is a
-- reservation row with status = 'held' (there is no pending_reservations
-- table), so replaces_reservation_id lives on app_private.reservations.
-- Manage and claim tokens are stored as SHA-256 hashes only.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- ---------------------------------------------------------------------------
-- Columns and constraints
-- ---------------------------------------------------------------------------

ALTER TABLE app_private.reservations
    ADD COLUMN IF NOT EXISTS customer_phone text,
    ADD COLUMN IF NOT EXISTS claim_token_hash bytea,
    ADD COLUMN IF NOT EXISTS transfer_status text NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS transfer_initiated_at timestamptz,
    ADD COLUMN IF NOT EXISTS transferred_at timestamptz,
    ADD COLUMN IF NOT EXISTS original_buyer_name text,
    ADD COLUMN IF NOT EXISTS original_buyer_email text,
    ADD COLUMN IF NOT EXISTS original_buyer_phone text,
    ADD COLUMN IF NOT EXISTS offered_to_waitlist_at timestamptz,
    ADD COLUMN IF NOT EXISTS relinquished_at timestamptz,
    ADD COLUMN IF NOT EXISTS replacement_reservation_id uuid
        REFERENCES app_private.reservations(id),
    ADD COLUMN IF NOT EXISTS replaces_reservation_id uuid
        REFERENCES app_private.reservations(id),
    ADD COLUMN IF NOT EXISTS refund_status text NOT NULL DEFAULT 'none';

ALTER TABLE app_private.reservations
    DROP CONSTRAINT IF EXISTS reservations_transfer_status_check,
    ADD CONSTRAINT reservations_transfer_status_check
        CHECK (transfer_status IN ('none', 'pending_claim', 'completed')),
    DROP CONSTRAINT IF EXISTS reservations_refund_status_check,
    ADD CONSTRAINT reservations_refund_status_check
        CHECK (refund_status IN (
            'none', 'pending', 'completed', 'manual_review'
        )),
    DROP CONSTRAINT IF EXISTS reservations_customer_phone_check,
    ADD CONSTRAINT reservations_customer_phone_check
        CHECK (customer_phone IS NULL
               OR char_length(customer_phone) BETWEEN 7 AND 32),
    DROP CONSTRAINT IF EXISTS reservations_status_check,
    ADD CONSTRAINT reservations_status_check
        CHECK (status = ANY (ARRAY[
            'held', 'confirmed', 'cancelled', 'expired', 'payment_issue',
            'offered_to_waitlist', 'relinquished_refunded'
        ]));

CREATE UNIQUE INDEX IF NOT EXISTS reservations_claim_token_hash_unique
    ON app_private.reservations (claim_token_hash)
    WHERE claim_token_hash IS NOT NULL;

-- One live checkout hold or confirmed purchase per offered reservation.
CREATE UNIQUE INDEX IF NOT EXISTS reservations_one_replacement_per_offer
    ON app_private.reservations (replaces_reservation_id)
    WHERE replaces_reservation_id IS NOT NULL
      AND status IN ('held', 'confirmed');

CREATE INDEX IF NOT EXISTS reservations_offered_to_waitlist
    ON app_private.reservations (slot_id)
    WHERE status = 'offered_to_waitlist';

CREATE INDEX IF NOT EXISTS reservations_relinquish_refund_pending
    ON app_private.reservations (relinquished_at)
    WHERE status = 'relinquished_refunded' AND refund_status = 'pending';

-- ---------------------------------------------------------------------------
-- Transfer audit table (service_role only)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.reservation_transfers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    reservation_id uuid NOT NULL
        REFERENCES app_private.reservations(id) ON DELETE RESTRICT,
    from_name text,
    from_email text,
    from_phone text,
    to_name text,
    to_email text,
    to_phone text,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'cancelled', 'completed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS reservation_transfers_reservation
    ON public.reservation_transfers (reservation_id, created_at DESC);

ALTER TABLE public.reservation_transfers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.reservation_transfers
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.reservation_transfers
    TO service_role;

-- ---------------------------------------------------------------------------
-- Shared business-rule constants (single source of truth)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.transfer_cutoff_hours()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$ SELECT 24; $$;

CREATE OR REPLACE FUNCTION app_private.standard_refund_window_hours()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$ SELECT 72; $$;

-- Wave occupancy including offered-to-waitlist reservations whose slot has
-- not been claimed yet. An unclaimed offer still occupies its capacity, so
-- offering a spot never increases total wave capacity.
CREATE OR REPLACE FUNCTION app_private.wave_occupancy(
    requested_wave timestamptz,
    exclude_a uuid DEFAULT NULL,
    exclude_b uuid DEFAULT NULL
)
RETURNS TABLE (standard_count integer, has_private boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT
    (count(*) FILTER (WHERE reservation.tier_type = 'standard'))::integer,
    COALESCE(bool_or(
        reservation.tier_type IN ('private_standard', 'private_presale')
    ), false)
FROM app_private.reservations AS reservation
JOIN app_private.reservation_slots AS slot ON slot.id = reservation.slot_id
WHERE slot.wave_starts_at = requested_wave
  AND reservation.id IS DISTINCT FROM exclude_a
  AND reservation.id IS DISTINCT FROM exclude_b
  AND (
      reservation.status = 'confirmed'
      OR (
          reservation.status = 'held'
          AND reservation.hold_expires_at > now()
      )
      OR (
          reservation.status = 'offered_to_waitlist'
          AND NOT EXISTS (
              SELECT 1
              FROM app_private.reservations AS claimant
              WHERE claimant.slot_id = reservation.slot_id
                AND claimant.id <> reservation.id
                AND (
                    claimant.status = 'confirmed'
                    OR (
                        claimant.status = 'held'
                        AND claimant.hold_expires_at > now()
                    )
                )
          )
      )
  );
$$;

-- ---------------------------------------------------------------------------
-- Availability: an offered reservation frees exactly its own slot
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.get_availability()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
WITH active_reservations AS (
    SELECT
        reservation.slot_id,
        slot.wave_starts_at,
        reservation.tier_type
    FROM app_private.reservations AS reservation
    JOIN app_private.reservation_slots AS slot
      ON slot.id = reservation.slot_id
    WHERE reservation.status = 'confirmed'
       OR (
           reservation.status = 'held'
           AND reservation.hold_expires_at > now()
       )
),
released_slots AS (
    SELECT reservation.slot_id, slot.wave_starts_at, reservation.tier_type
    FROM app_private.reservations AS reservation
    JOIN app_private.reservation_slots AS slot
      ON slot.id = reservation.slot_id
    WHERE reservation.status = 'offered_to_waitlist'
      AND slot.wave_starts_at > now()
      AND NOT EXISTS (
          SELECT 1
          FROM active_reservations AS active
          WHERE active.slot_id = reservation.slot_id
      )
),
occupied AS (
    SELECT slot_id, wave_starts_at, tier_type FROM active_reservations
    UNION ALL
    SELECT slot_id, wave_starts_at, tier_type FROM released_slots
),
wave_occupancy AS (
    SELECT
        wave_starts_at,
        count(*) FILTER (WHERE tier_type = 'standard') AS standard_count,
        COALESCE(bool_or(
            tier_type IN ('private_standard', 'private_presale')
        ), false) AS has_private
    FROM occupied
    GROUP BY wave_starts_at
),
available_slots AS (
    SELECT
        slot.*,
        EXISTS (
            SELECT 1 FROM released_slots AS released
            WHERE released.slot_id = slot.id
        ) AS released
    FROM app_private.reservation_slots AS slot
    LEFT JOIN wave_occupancy AS occupancy
      ON occupancy.wave_starts_at = slot.wave_starts_at
    WHERE slot.is_open = true
      AND slot.starts_at >= now()
      AND (
          EXISTS (
              SELECT 1 FROM released_slots AS released
              WHERE released.slot_id = slot.id
          )
          OR (
              slot.experience = 'standard'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) < 4
              AND NOT EXISTS (
                  SELECT 1
                  FROM occupied AS taken
                  WHERE taken.slot_id = slot.id
              )
          )
          OR (
              slot.experience = 'private'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) = 0
          )
      )
),
private_waves AS (
    SELECT occupancy.wave_starts_at
    FROM wave_occupancy AS occupancy
    WHERE occupancy.has_private
      AND NOT EXISTS (
          SELECT 1
          FROM available_slots AS open_slot
          WHERE open_slot.wave_starts_at = occupancy.wave_starts_at
            AND open_slot.experience = 'private'
      )
),
standard_waves AS (
    SELECT wave_starts_at
    FROM wave_occupancy
    WHERE standard_count > 0
      AND NOT has_private
)
SELECT jsonb_build_object(
    'slots',
    COALESCE((
        SELECT jsonb_agg(
            jsonb_build_object(
                'id', id,
                'starts_at', starts_at,
                'wave_starts_at', wave_starts_at,
                'experience', experience,
                'released', released
            )
            ORDER BY starts_at
        )
        FROM available_slots
    ), '[]'::jsonb),
    'privateBookedWaves',
    COALESCE((
        SELECT jsonb_agg(wave_starts_at ORDER BY wave_starts_at)
        FROM private_waves
    ), '[]'::jsonb),
    'standardBookedWaves',
    COALESCE((
        SELECT jsonb_agg(wave_starts_at ORDER BY wave_starts_at)
        FROM standard_waves
    ), '[]'::jsonb),
    'privatePresaleExpiresAt',
    (
        SELECT expires_at
        FROM app_private.pricing_tiers
        WHERE tier_type = 'private_presale'
          AND is_active = true
        LIMIT 1
    )
);
$$;

-- ---------------------------------------------------------------------------
-- Hold creation: lock the specific offered row a hold replaces
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.create_reservation_hold(
    requested_slot_id uuid,
    requested_tier_type text,
    requested_customer_name text,
    requested_customer_email text,
    requested_adult_count integer,
    requested_child_count integer,
    requested_vehicle_type text,
    requested_invite_jti text DEFAULT NULL,
    requested_invite_email text DEFAULT NULL
)
RETURNS app_private.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    requested_slot app_private.reservation_slots;
    requested_price app_private.pricing_tiers;
    invite app_private.private_pass_invites;
    new_reservation app_private.reservations;
    offered app_private.reservations;
    requested_total_cents integer;
    active_standard_count integer;
    has_active_private boolean;
BEGIN
    IF requested_tier_type NOT IN (
        'standard',
        'private_standard',
        'private_presale'
    ) THEN
        RAISE EXCEPTION 'INVALID_TIER' USING ERRCODE = 'P0001';
    END IF;
    IF requested_vehicle_type IS NULL
       OR requested_vehicle_type NOT IN ('car', 'suv', 'minivan', 'unspecified')
       OR requested_adult_count NOT BETWEEN 1 AND 8
       OR requested_child_count NOT BETWEEN 0 AND 7
       OR requested_adult_count + requested_child_count > 8
       OR (
           requested_tier_type = 'standard'
           AND requested_vehicle_type IN ('car', 'unspecified')
           AND requested_adult_count + requested_child_count > 5
       )
       OR (
           requested_tier_type <> 'standard'
           AND requested_adult_count > 5
       ) THEN
        RAISE EXCEPTION 'INVALID_PARTY_SIZE' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO requested_slot
    FROM app_private.reservation_slots
    WHERE id = requested_slot_id
    FOR UPDATE;

    IF requested_slot.id IS NULL OR NOT requested_slot.is_open
       OR requested_slot.starts_at <= now()
       OR (
           requested_tier_type = 'standard'
           AND requested_slot.experience <> 'standard'
       )
       OR (
           requested_tier_type <> 'standard'
           AND requested_slot.experience <> 'private'
       ) THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(requested_slot.wave_starts_at::text, 0)
    );

    UPDATE app_private.reservations AS reservation
    SET status = 'expired',
        hold_expires_at = NULL
    FROM app_private.reservation_slots AS slot
    WHERE reservation.slot_id = slot.id
      AND slot.wave_starts_at = requested_slot.wave_starts_at
      AND reservation.status = 'held'
      AND reservation.hold_expires_at <= now();

    -- Lock the offered reservation this hold would replace (if any).
    SELECT * INTO offered
    FROM app_private.reservations AS reservation
    WHERE reservation.slot_id = requested_slot.id
      AND reservation.status = 'offered_to_waitlist'
      AND requested_slot.wave_starts_at > now()
      AND NOT EXISTS (
          SELECT 1
          FROM app_private.reservations AS claimant
          WHERE claimant.slot_id = reservation.slot_id
            AND claimant.id <> reservation.id
            AND (
                claimant.status = 'confirmed'
                OR (
                    claimant.status = 'held'
                    AND claimant.hold_expires_at > now()
                )
            )
      )
    ORDER BY reservation.offered_to_waitlist_at
    LIMIT 1
    FOR UPDATE;

    IF offered.id IS NOT NULL AND offered.tier_type IS DISTINCT FROM (
        CASE
            WHEN requested_tier_type = 'standard' THEN 'standard'
            ELSE offered.tier_type
        END
    ) THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    IF offered.id IS NOT NULL
       AND (offered.tier_type = 'standard')
           <> (requested_tier_type = 'standard') THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    SELECT occupancy.standard_count, occupancy.has_private
    INTO active_standard_count, has_active_private
    FROM app_private.wave_occupancy(
        requested_slot.wave_starts_at,
        offered.id
    ) AS occupancy;

    IF requested_tier_type = 'standard' THEN
        IF has_active_private
           OR active_standard_count >= 4
           OR EXISTS (
               SELECT 1
               FROM app_private.reservations AS reservation
               WHERE reservation.slot_id = requested_slot.id
                 AND reservation.status IN ('held', 'confirmed')
           ) THEN
            RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
        END IF;
    ELSIF has_active_private OR active_standard_count > 0
          OR EXISTS (
              SELECT 1
              FROM app_private.reservations AS reservation
              WHERE reservation.slot_id = requested_slot.id
                AND reservation.status IN ('held', 'confirmed')
          ) THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    IF requested_tier_type = 'private_presale' THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('private_presale_global_cap', 0)
        );

        IF (
            SELECT count(*)
            FROM app_private.reservations AS reservation
            WHERE reservation.tier_type = 'private_presale'
              AND reservation.id IS DISTINCT FROM offered.id
              AND (
                  reservation.status IN ('held', 'confirmed')
                  OR (
                      reservation.status = 'offered_to_waitlist'
                      AND NOT EXISTS (
                          SELECT 1
                          FROM app_private.reservations AS claimant
                          WHERE claimant.replaces_reservation_id
                                    = reservation.id
                            AND claimant.status IN ('held', 'confirmed')
                      )
                  )
              )
        ) >= 20 THEN
            RAISE EXCEPTION 'PRESALE_SOLD_OUT' USING ERRCODE = 'P0001';
        END IF;

        SELECT * INTO invite
        FROM app_private.private_pass_invites
        WHERE jti = requested_invite_jti
        FOR UPDATE;

        IF invite.jti IS NULL
           OR invite.consumed_at IS NOT NULL
           OR invite.expires_at <= now()
           OR (
               invite.email IS NOT NULL
               AND lower(btrim(invite.email))
                   <> lower(btrim(requested_customer_email))
           )
           OR (
               requested_invite_email IS NOT NULL
               AND lower(btrim(requested_invite_email))
                   <> lower(btrim(requested_customer_email))
           ) THEN
            RAISE EXCEPTION 'INVALID_OR_USED_INVITE' USING ERRCODE = 'P0001';
        END IF;
    END IF;

    SELECT * INTO requested_price
    FROM app_private.pricing_tiers
    WHERE tier_type = requested_tier_type
      AND is_active = true
      AND (expires_at IS NULL OR expires_at > now());

    IF requested_price.tier_type IS NULL THEN
        RAISE EXCEPTION 'TIER_NOT_AVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    requested_total_cents := CASE
        WHEN requested_tier_type = 'standard'
            THEN requested_price.unit_amount_cents * requested_adult_count
        ELSE requested_price.unit_amount_cents
    END;

    INSERT INTO app_private.reservations (
        slot_id,
        starts_at,
        experience,
        tier_type,
        invite_jti,
        customer_name,
        customer_email,
        adult_count,
        child_count,
        vehicle_type,
        total_cents,
        hold_expires_at,
        replaces_reservation_id
    ) VALUES (
        requested_slot.id,
        requested_slot.starts_at,
        requested_slot.experience,
        requested_tier_type,
        requested_invite_jti,
        btrim(requested_customer_name),
        lower(btrim(requested_customer_email)),
        requested_adult_count,
        requested_child_count,
        requested_vehicle_type,
        requested_total_cents,
        now() + interval '10 minutes',
        offered.id
    )
    RETURNING * INTO new_reservation;

    IF requested_tier_type = 'private_presale' THEN
        UPDATE app_private.private_pass_invites
        SET consumed_at = now(),
            reservation_id = new_reservation.id
        WHERE jti = requested_invite_jti;
    END IF;

    INSERT INTO app_private.audit_logs (
        event_type,
        entity_type,
        entity_id,
        details
    ) VALUES (
        'reservation.hold_created',
        'reservation',
        new_reservation.id::text,
        jsonb_build_object(
            'tier_type', requested_tier_type,
            'slot_id', requested_slot.id,
            'vehicle_type', requested_vehicle_type,
            'expires_at', new_reservation.hold_expires_at,
            'replaces_reservation_id', offered.id
        )
    );

    RETURN new_reservation;
END;
$$;

-- ---------------------------------------------------------------------------
-- Waitlist swap: Buyer B settled, so Buyer A's spot is relinquished
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.complete_waitlist_swap(
    p_new_reservation_id uuid,
    p_replaced_reservation_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    buyer_b app_private.reservations;
    buyer_a app_private.reservations;
    already boolean := false;
BEGIN
    IF p_new_reservation_id IS NULL OR p_replaced_reservation_id IS NULL THEN
        RETURN NULL;
    END IF;

    PERFORM 1
    FROM app_private.reservations
    WHERE id IN (p_new_reservation_id, p_replaced_reservation_id)
    ORDER BY id
    FOR UPDATE;

    SELECT * INTO buyer_b
    FROM app_private.reservations WHERE id = p_new_reservation_id;
    SELECT * INTO buyer_a
    FROM app_private.reservations WHERE id = p_replaced_reservation_id;

    IF buyer_b.id IS NULL OR buyer_a.id IS NULL
       OR buyer_b.status <> 'confirmed'
       OR buyer_b.payment_status <> 'paid'
       OR buyer_b.replaces_reservation_id IS DISTINCT FROM buyer_a.id THEN
        RETURN NULL;
    END IF;

    IF buyer_a.status = 'relinquished_refunded'
       AND buyer_a.replacement_reservation_id = buyer_b.id THEN
        already := true;
    ELSIF buyer_a.status <> 'offered_to_waitlist' THEN
        RETURN NULL;
    ELSE
        UPDATE app_private.reservations
        SET status = 'relinquished_refunded',
            relinquished_at = now(),
            replacement_reservation_id = buyer_b.id,
            refund_status = CASE
                WHEN square_payment_id IS NULL THEN 'manual_review'
                ELSE 'pending'
            END
        WHERE id = buyer_a.id;

        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'reservation.waitlist_swap_completed',
            'reservation',
            buyer_a.id::text,
            jsonb_build_object(
                'replacement_reservation_id', buyer_b.id,
                'amount_cents', buyer_a.total_cents
            )
        );
    END IF;

    RETURN jsonb_build_object(
        'already_completed', already,
        'replaced_reservation_id', buyer_a.id,
        'new_reservation_id', buyer_b.id,
        'square_payment_id', buyer_a.square_payment_id,
        'amount_cents', buyer_a.total_cents,
        'buyer_a_name', buyer_a.customer_name,
        'buyer_a_email', buyer_a.customer_email,
        'starts_at', buyer_a.starts_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_pending_relinquish_refunds()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
        'reservation_id', reservation.id,
        'payment_id', reservation.square_payment_id,
        'amount_cents', reservation.total_cents,
        'customer_name', reservation.customer_name,
        'customer_email', reservation.customer_email,
        'starts_at', reservation.starts_at
    )
    ORDER BY reservation.relinquished_at
), '[]'::jsonb)
FROM app_private.reservations AS reservation
WHERE reservation.status = 'relinquished_refunded'
  AND reservation.refund_status = 'pending'
  AND reservation.square_refund_id IS NULL
  AND reservation.square_payment_id IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION app_private.mark_relinquish_refund_manual_review(
    p_reservation_id uuid,
    p_error text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    UPDATE app_private.reservations
    SET refund_status = 'manual_review'
    WHERE id = p_reservation_id
      AND status = 'relinquished_refunded'
      AND refund_status = 'pending'
      AND square_refund_id IS NULL;

    IF FOUND THEN
        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'reservation.relinquish_refund_manual_review',
            'reservation',
            p_reservation_id::text,
            jsonb_build_object(
                'error', left(COALESCE(p_error, 'Unknown error'), 500),
                'recorded_at', now()
            )
        );
    END IF;
    RETURN FOUND;
END;
$$;

-- ---------------------------------------------------------------------------
-- Payment / refund reconciliation (adds swap and relinquished handling)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.reconcile_square_payment(
    requested_reservation_id uuid,
    requested_payment_id text,
    requested_payment_status text,
    requested_amount_cents bigint,
    requested_currency text,
    requested_location_id text,
    expected_location_id text,
    requested_risk_level text,
    requested_processing_fee_cents bigint,
    requested_receipt_url text,
    requested_updated_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    current_reservation app_private.reservations;
    reservation_slot app_private.reservation_slots;
    net_proceeds bigint;
    active_standard_count integer;
    has_active_private boolean;
    inventory_conflict boolean;
BEGIN
    SELECT * INTO current_reservation
    FROM app_private.reservations
    WHERE id = requested_reservation_id
       OR square_payment_id = requested_payment_id
    ORDER BY (id = requested_reservation_id) DESC
    LIMIT 1
    FOR UPDATE;

    IF current_reservation.id IS NULL
       OR (
           current_reservation.square_payment_id IS NOT NULL
           AND current_reservation.square_payment_id
               IS DISTINCT FROM requested_payment_id
       ) THEN
        RETURN false;
    END IF;
    IF current_reservation.square_payment_updated_at IS NOT NULL
       AND current_reservation.square_payment_updated_at >= requested_updated_at THEN
        RETURN true;
    END IF;

    IF requested_payment_status = 'COMPLETED' AND (
        requested_amount_cents IS DISTINCT FROM current_reservation.total_cents
        OR requested_currency IS DISTINCT FROM 'USD'
        OR requested_location_id IS DISTINCT FROM expected_location_id
        OR requested_risk_level = 'HIGH'
    ) THEN
        INSERT INTO app_private.audit_logs (
            event_type,
            entity_type,
            entity_id,
            details
        ) VALUES (
            'payment.integrity_rejected',
            'reservation',
            current_reservation.id::text,
            jsonb_build_object(
                'payment_id', requested_payment_id,
                'amount_cents', requested_amount_cents,
                'currency', requested_currency,
                'location_id', requested_location_id,
                'risk_level', requested_risk_level
            )
        );
        RETURN false;
    END IF;

    IF requested_payment_status = 'COMPLETED' THEN
        IF EXISTS (
            SELECT 1
            FROM app_private.audit_logs
            WHERE event_type = 'payment.inventory_conflict'
              AND entity_id = current_reservation.id::text
              AND details->>'payment_id' = requested_payment_id
        ) THEN
            RETURN false;
        END IF;

        IF current_reservation.status NOT IN (
            'held',
            'confirmed',
            'expired',
            'payment_issue'
        ) THEN
            INSERT INTO app_private.audit_logs (
                event_type,
                entity_type,
                entity_id,
                details
            ) VALUES (
                'payment.status_rejected',
                'reservation',
                current_reservation.id::text,
                jsonb_build_object(
                    'payment_id', requested_payment_id,
                    'reservation_status', current_reservation.status
                )
            );
            RETURN false;
        END IF;

        SELECT slot.* INTO reservation_slot
        FROM app_private.reservation_slots AS slot
        WHERE slot.id = current_reservation.slot_id;

        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended(
                reservation_slot.wave_starts_at::text,
                0
            )
        );

        IF current_reservation.status <> 'confirmed'
           AND NOT (
               current_reservation.status = 'held'
               AND current_reservation.hold_expires_at > now()
           ) THEN
            SELECT occupancy.standard_count, occupancy.has_private
            INTO active_standard_count, has_active_private
            FROM app_private.wave_occupancy(
                reservation_slot.wave_starts_at,
                current_reservation.id,
                current_reservation.replaces_reservation_id
            ) AS occupancy;

            inventory_conflict := CASE
                WHEN current_reservation.tier_type = 'standard' THEN
                    has_active_private
                    OR active_standard_count >= 4
                    OR EXISTS (
                        SELECT 1
                        FROM app_private.reservations AS reservation
                        WHERE reservation.id <> current_reservation.id
                          AND reservation.slot_id = current_reservation.slot_id
                          AND (
                              reservation.status = 'confirmed'
                              OR (
                                  reservation.status = 'held'
                                  AND reservation.hold_expires_at > now()
                              )
                          )
                    )
                ELSE has_active_private
                    OR active_standard_count > 0
                    OR EXISTS (
                        SELECT 1
                        FROM app_private.reservations AS reservation
                        WHERE reservation.id <> current_reservation.id
                          AND reservation.slot_id = current_reservation.slot_id
                          AND (
                              reservation.status = 'confirmed'
                              OR (
                                  reservation.status = 'held'
                                  AND reservation.hold_expires_at > now()
                              )
                          )
                    )
            END;

            IF inventory_conflict THEN
                INSERT INTO app_private.audit_logs (
                    event_type,
                    entity_type,
                    entity_id,
                    details
                ) VALUES (
                    'payment.inventory_conflict',
                    'reservation',
                    current_reservation.id::text,
                    jsonb_build_object(
                        'payment_id', requested_payment_id,
                        'slot_id', current_reservation.slot_id,
                        'wave_starts_at',
                            reservation_slot.wave_starts_at,
                        'reservation_status',
                            current_reservation.status
                    )
                );
                RETURN false;
            END IF;
        END IF;
    END IF;

    UPDATE app_private.reservations
    SET square_payment_id = requested_payment_id,
        square_receipt_url = COALESCE(
            requested_receipt_url,
            square_receipt_url
        ),
        square_payment_updated_at = requested_updated_at,
        square_risk_level = requested_risk_level,
        status = CASE
            WHEN requested_payment_status = 'COMPLETED' THEN 'confirmed'
            WHEN requested_payment_status IN ('FAILED', 'CANCELED')
                THEN 'payment_issue'
            ELSE status
        END,
        payment_status = CASE
            WHEN requested_payment_status = 'COMPLETED' THEN 'paid'
            ELSE payment_status
        END,
        hold_expires_at = CASE
            WHEN requested_payment_status IN (
                'COMPLETED',
                'FAILED',
                'CANCELED'
            ) THEN NULL
            ELSE hold_expires_at
        END
    WHERE id = current_reservation.id;

    IF requested_payment_status = 'COMPLETED' THEN
        net_proceeds := requested_amount_cents
            - GREATEST(COALESCE(requested_processing_fee_cents, 0), 0);
        INSERT INTO app_private.foundation_ledger (
            reservation_id,
            square_object_id,
            entry_type,
            net_proceeds_cents,
            allocation_cents
        ) VALUES (
            current_reservation.id,
            requested_payment_id,
            'payment',
            net_proceeds,
            NULL
        )
        ON CONFLICT (square_object_id, entry_type) DO NOTHING;

        IF current_reservation.replaces_reservation_id IS NOT NULL THEN
            PERFORM app_private.complete_waitlist_swap(
                current_reservation.id,
                current_reservation.replaces_reservation_id
            );
        END IF;
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.reconcile_square_refund(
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
    current_reservation app_private.reservations;
    completed_refund_total bigint;
    has_pending_refund boolean;
BEGIN
    SELECT * INTO current_reservation
    FROM app_private.reservations
    WHERE square_payment_id = requested_payment_id
    FOR UPDATE;

    IF current_reservation.id IS NULL THEN
        RETURN false;
    END IF;

    INSERT INTO app_private.square_refunds (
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
    SET payment_id = EXCLUDED.payment_id,
        status = EXCLUDED.status,
        amount_cents = EXCLUDED.amount_cents,
        updated_at = EXCLUDED.updated_at
    WHERE app_private.square_refunds.updated_at < EXCLUDED.updated_at;

    SELECT
        COALESCE(
            sum(amount_cents) FILTER (WHERE status = 'COMPLETED'),
            0
        ),
        COALESCE(bool_or(status = 'PENDING'), false)
    INTO completed_refund_total, has_pending_refund
    FROM app_private.square_refunds
    WHERE payment_id = requested_payment_id;

    UPDATE app_private.reservations
    SET square_refund_id = requested_refund_id,
        square_refund_updated_at = requested_updated_at,
        status = CASE
            WHEN completed_refund_total >= total_cents
                 AND status <> 'relinquished_refunded' THEN 'cancelled'
            ELSE status
        END,
        payment_status = CASE
            WHEN completed_refund_total >= total_cents THEN 'refunded'
            WHEN has_pending_refund THEN 'refund_pending'
            WHEN completed_refund_total > 0 THEN 'partially_refunded'
            ELSE 'paid'
        END,
        refund_status = CASE
            WHEN status <> 'relinquished_refunded' THEN refund_status
            WHEN completed_refund_total >= total_cents THEN 'completed'
            ELSE 'pending'
        END
    WHERE id = current_reservation.id;

    IF requested_refund_status = 'COMPLETED' THEN
        INSERT INTO app_private.foundation_ledger (
            reservation_id,
            square_object_id,
            entry_type,
            net_proceeds_cents,
            allocation_cents
        ) VALUES (
            current_reservation.id,
            requested_refund_id,
            'refund',
            -requested_refund_amount,
            NULL
        )
        ON CONFLICT (square_object_id, entry_type) DO NOTHING;
    END IF;

    RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- Existing guest refund flow: Standard Pass only, never mid-transfer
-- ---------------------------------------------------------------------------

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
      AND status IN ('confirmed', 'offered_to_waitlist')
      AND transfer_status IN ('none', 'pending_claim');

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
        reservation.tier_type = 'standard'
        AND reservation.status = 'confirmed'
        AND reservation.payment_status = 'paid'
        AND reservation.transfer_status = 'none'
        AND reservation.starts_at > now()
            + make_interval(hours => app_private.standard_refund_window_hours()),
    'refund_deadline', reservation.starts_at
        - make_interval(hours => app_private.standard_refund_window_hours())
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
    IF normalized_actor_type = 'guest' AND target.tier_type <> 'standard' THEN
        RAISE EXCEPTION 'PRIVATE_PASS_FINAL_SALE' USING ERRCODE = 'P0001';
    END IF;
    IF normalized_actor_type = 'guest'
       AND target.transfer_status <> 'none' THEN
        RAISE EXCEPTION 'RESERVATION_NOT_REFUNDABLE' USING ERRCODE = 'P0001';
    END IF;
    IF normalized_actor_type = 'guest'
       AND target.starts_at <= now() + make_interval(
           hours => app_private.standard_refund_window_hours()
       ) THEN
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

-- ---------------------------------------------------------------------------
-- Manage status (display metadata only)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.get_manage_status(
    p_manage_token text DEFAULT NULL,
    p_claim_token text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r app_private.reservations;
    slot app_private.reservation_slots;
    cutoff timestamptz;
    cutoff_closed boolean;
    hold_active boolean;
    by_claim boolean := p_manage_token IS NULL;
BEGIN
    IF p_manage_token IS NOT NULL THEN
        SELECT * INTO r
        FROM app_private.reservations
        WHERE manage_token_hash = extensions.digest(p_manage_token, 'sha256');
    ELSIF p_claim_token IS NOT NULL THEN
        SELECT * INTO r
        FROM app_private.reservations
        WHERE claim_token_hash = extensions.digest(p_claim_token, 'sha256')
          AND transfer_status = 'pending_claim';
    END IF;
    IF r.id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT * INTO slot FROM app_private.reservation_slots WHERE id = r.slot_id;
    cutoff := r.starts_at
        - make_interval(hours => app_private.transfer_cutoff_hours());
    cutoff_closed := now() >= cutoff;
    hold_active := EXISTS (
        SELECT 1
        FROM app_private.reservations AS hold
        WHERE hold.replaces_reservation_id = r.id
          AND hold.status = 'held'
          AND hold.hold_expires_at > now()
    );

    RETURN jsonb_build_object(
        'id', r.id,
        'mode', CASE WHEN by_claim THEN 'claim' ELSE 'manage' END,
        'experience', r.experience,
        'tier_type', r.tier_type,
        'starts_at', r.starts_at,
        'wave_starts_at', slot.wave_starts_at,
        'status', r.status,
        'transfer_status', r.transfer_status,
        'refund_status', r.refund_status,
        'first_name', split_part(btrim(r.customer_name), ' ', 1),
        'adult_count', r.adult_count,
        'child_count', r.child_count,
        'transfer_cutoff_at', cutoff,
        'cutoff_passed', cutoff_closed,
        'has_active_replacement_hold', hold_active,
        'transfer_nonce', CASE
            WHEN r.transfer_status = 'pending_claim'
                THEN (extract(epoch FROM r.transfer_initiated_at)
                      * 1000000)::bigint::text
        END,
        'can_transfer',
            r.status = 'confirmed' AND r.payment_status = 'paid'
            AND r.transfer_status = 'none' AND NOT cutoff_closed,
        'can_offer',
            r.status = 'confirmed' AND r.payment_status = 'paid'
            AND r.transfer_status = 'none'
            AND slot.wave_starts_at > now(),
        'can_withdraw_offer',
            r.status = 'offered_to_waitlist' AND NOT hold_active,
        'can_claim',
            r.status = 'confirmed' AND r.transfer_status = 'pending_claim'
            AND NOT cutoff_closed,
        'refund_eligible',
            r.tier_type = 'standard' AND r.status = 'confirmed'
            AND r.payment_status = 'paid' AND r.transfer_status = 'none'
            AND r.starts_at > now() + make_interval(
                hours => app_private.standard_refund_window_hours()
            ),
        'refund_deadline', r.starts_at - make_interval(
            hours => app_private.standard_refund_window_hours()
        )
    );
END;
$$;

-- Upcoming reservations whose guest may receive a manage link.
CREATE OR REPLACE FUNCTION app_private.get_manage_link_targets(
    p_email text
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
        'id', reservation.id,
        'starts_at', reservation.starts_at,
        'experience', reservation.experience,
        'customer_name', reservation.customer_name
    )
    ORDER BY reservation.starts_at
), '[]'::jsonb)
FROM (
    SELECT *
    FROM app_private.reservations
    WHERE customer_email = lower(btrim(p_email))
      AND status IN ('confirmed', 'offered_to_waitlist')
      AND transfer_status IN ('none', 'pending_claim')
      AND starts_at > now()
    ORDER BY starts_at
    LIMIT 10
) AS reservation;
$$;

-- ---------------------------------------------------------------------------
-- Transfer & Claim
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.begin_reservation_transfer(
    p_manage_token text,
    p_to_name text DEFAULT NULL,
    p_to_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r app_private.reservations;
    started timestamptz := now();
BEGIN
    IF p_manage_token IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO r
    FROM app_private.reservations
    WHERE manage_token_hash = extensions.digest(p_manage_token, 'sha256')
    FOR UPDATE;

    IF r.id IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;
    IF r.status <> 'confirmed' OR r.payment_status <> 'paid' THEN
        RAISE EXCEPTION 'RESERVATION_NOT_TRANSFERABLE' USING ERRCODE = 'P0001';
    END IF;
    IF r.transfer_status <> 'none' THEN
        RAISE EXCEPTION 'TRANSFER_NOT_AVAILABLE' USING ERRCODE = 'P0001';
    END IF;
    IF started >= r.starts_at
        - make_interval(hours => app_private.transfer_cutoff_hours()) THEN
        RAISE EXCEPTION 'TRANSFER_WINDOW_CLOSED' USING ERRCODE = 'P0001';
    END IF;

    UPDATE app_private.reservations
    SET transfer_status = 'pending_claim',
        transfer_initiated_at = started,
        original_buyer_name = COALESCE(original_buyer_name, customer_name),
        original_buyer_email = COALESCE(original_buyer_email, customer_email),
        original_buyer_phone = COALESCE(original_buyer_phone, customer_phone)
    WHERE id = r.id;

    INSERT INTO public.reservation_transfers (
        reservation_id, from_name, from_email, from_phone, to_name, to_email
    ) VALUES (
        r.id, r.customer_name, r.customer_email, r.customer_phone,
        NULLIF(btrim(p_to_name), ''),
        NULLIF(lower(btrim(p_to_email)), '')
    );

    RETURN jsonb_build_object(
        'reservation_id', r.id,
        'nonce', (extract(epoch FROM started) * 1000000)::bigint::text,
        'starts_at', r.starts_at,
        'experience', r.experience,
        'from_name', r.customer_name
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.store_transfer_claim_token(
    p_reservation_id uuid,
    p_claim_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    IF char_length(p_claim_token) NOT BETWEEN 32 AND 256 THEN
        RETURN false;
    END IF;
    UPDATE app_private.reservations
    SET claim_token_hash = extensions.digest(p_claim_token, 'sha256')
    WHERE id = p_reservation_id
      AND status = 'confirmed'
      AND transfer_status = 'pending_claim';
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.cancel_reservation_transfer(
    p_manage_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r app_private.reservations;
BEGIN
    SELECT * INTO r
    FROM app_private.reservations
    WHERE manage_token_hash = extensions.digest(p_manage_token, 'sha256')
    FOR UPDATE;

    IF r.id IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;
    IF r.transfer_status <> 'pending_claim' THEN
        RAISE EXCEPTION 'TRANSFER_NOT_PENDING' USING ERRCODE = 'P0001';
    END IF;

    UPDATE app_private.reservations
    SET transfer_status = 'none',
        claim_token_hash = NULL,
        transfer_initiated_at = NULL
    WHERE id = r.id;

    UPDATE public.reservation_transfers
    SET status = 'cancelled'
    WHERE reservation_id = r.id AND status = 'pending';

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.complete_reservation_transfer(
    p_claim_token text,
    p_name text,
    p_email text,
    p_phone text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r app_private.reservations;
    new_name text := btrim(p_name);
    new_email text := lower(btrim(p_email));
    new_phone text := btrim(p_phone);
BEGIN
    IF p_claim_token IS NULL
       OR char_length(new_name) NOT BETWEEN 1 AND 120
       OR char_length(new_email) NOT BETWEEN 3 AND 254
       OR position('@' IN new_email) <= 1
       OR char_length(new_phone) NOT BETWEEN 7 AND 32 THEN
        RAISE EXCEPTION 'INVALID_CLAIM_DETAILS' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO r
    FROM app_private.reservations
    WHERE claim_token_hash = extensions.digest(p_claim_token, 'sha256')
    FOR UPDATE;

    IF r.id IS NULL THEN
        RAISE EXCEPTION 'INVALID_CLAIM_TOKEN' USING ERRCODE = 'P0001';
    END IF;
    IF r.status <> 'confirmed' OR r.transfer_status <> 'pending_claim' THEN
        RAISE EXCEPTION 'TRANSFER_NOT_PENDING' USING ERRCODE = 'P0001';
    END IF;
    IF now() >= r.starts_at
        - make_interval(hours => app_private.transfer_cutoff_hours()) THEN
        RAISE EXCEPTION 'TRANSFER_WINDOW_CLOSED' USING ERRCODE = 'P0001';
    END IF;

    UPDATE app_private.reservations
    SET original_buyer_name = COALESCE(original_buyer_name, customer_name),
        original_buyer_email = COALESCE(original_buyer_email, customer_email),
        original_buyer_phone = COALESCE(original_buyer_phone, customer_phone),
        customer_name = new_name,
        customer_email = new_email,
        customer_phone = new_phone,
        transfer_status = 'completed',
        transferred_at = now(),
        claim_token_hash = NULL,
        manage_token_hash = NULL
    WHERE id = r.id;

    UPDATE public.reservation_transfers
    SET status = 'completed',
        completed_at = now(),
        to_name = new_name,
        to_email = new_email,
        to_phone = new_phone
    WHERE id = (
        SELECT transfer.id
        FROM public.reservation_transfers AS transfer
        WHERE transfer.reservation_id = r.id AND transfer.status = 'pending'
        ORDER BY transfer.created_at DESC
        LIMIT 1
    );

    INSERT INTO app_private.audit_logs (
        event_type, entity_type, entity_id, details
    ) VALUES (
        'reservation.transfer_completed',
        'reservation',
        r.id::text,
        jsonb_build_object('transferred_at', now())
    );

    RETURN jsonb_build_object(
        'reservation_id', r.id,
        'experience', r.experience,
        'starts_at', r.starts_at,
        'adult_count', r.adult_count,
        'child_count', r.child_count,
        'total_cents', r.total_cents,
        'receipt_url', r.square_receipt_url,
        'from_name', r.customer_name,
        'from_email', r.customer_email,
        'to_name', new_name,
        'to_email', new_email
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- Offer spot to waitlist
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.offer_spot_to_waitlist(
    p_manage_token text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r app_private.reservations;
    slot app_private.reservation_slots;
BEGIN
    IF p_manage_token IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO r
    FROM app_private.reservations
    WHERE manage_token_hash = extensions.digest(p_manage_token, 'sha256')
    FOR UPDATE;

    IF r.id IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;
    IF r.status <> 'confirmed' OR r.payment_status <> 'paid'
       OR r.transfer_status <> 'none' THEN
        RAISE EXCEPTION 'RESERVATION_NOT_OFFERABLE' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO slot FROM app_private.reservation_slots WHERE id = r.slot_id;
    IF slot.wave_starts_at <= now() OR r.checked_in_at IS NOT NULL THEN
        RAISE EXCEPTION 'WAVE_STARTED' USING ERRCODE = 'P0001';
    END IF;

    UPDATE app_private.reservations
    SET status = 'offered_to_waitlist',
        offered_to_waitlist_at = now()
    WHERE id = r.id;

    INSERT INTO app_private.audit_logs (
        event_type, entity_type, entity_id, details
    ) VALUES (
        'reservation.offered_to_waitlist',
        'reservation',
        r.id::text,
        jsonb_build_object('offered_at', now())
    );

    RETURN jsonb_build_object(
        'reservation_id', r.id,
        'experience', r.experience,
        'starts_at', r.starts_at,
        'wave_starts_at', slot.wave_starts_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION app_private.withdraw_waitlist_offer(
    p_manage_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    r app_private.reservations;
BEGIN
    IF p_manage_token IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;

    SELECT * INTO r
    FROM app_private.reservations
    WHERE manage_token_hash = extensions.digest(p_manage_token, 'sha256')
    FOR UPDATE;

    IF r.id IS NULL THEN
        RAISE EXCEPTION 'INVALID_MANAGE_TOKEN' USING ERRCODE = 'P0001';
    END IF;
    IF r.status <> 'offered_to_waitlist' THEN
        RAISE EXCEPTION 'OFFER_NOT_ACTIVE' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM app_private.reservations AS claimant
        WHERE claimant.id <> r.id
          AND claimant.slot_id = r.slot_id
          AND (
              claimant.status = 'confirmed'
              OR (
                  claimant.status = 'held'
                  AND claimant.hold_expires_at > now()
              )
          )
    ) THEN
        RAISE EXCEPTION 'REPLACEMENT_IN_CHECKOUT' USING ERRCODE = 'P0001';
    END IF;

    UPDATE app_private.reservations
    SET status = 'confirmed',
        offered_to_waitlist_at = NULL
    WHERE id = r.id;

    INSERT INTO app_private.audit_logs (
        event_type, entity_type, entity_id, details
    ) VALUES (
        'reservation.waitlist_offer_withdrawn',
        'reservation',
        r.id::text,
        jsonb_build_object('withdrawn_at', now())
    );
    RETURN true;
END;
$$;

-- ---------------------------------------------------------------------------
-- Admin views: skip relinquished rows, show original buyer and refund state
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.get_admin_check_in_states(
    requested_date date
)
RETURNS TABLE (reservation_id uuid, checked_in_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    day_start timestamptz;
    day_end timestamptz;
BEGIN
    IF requested_date IS NULL THEN
        RAISE EXCEPTION 'INVALID_DATE' USING ERRCODE = 'P0001';
    END IF;

    day_start := requested_date::timestamp AT TIME ZONE 'America/New_York';
    day_end := (requested_date + 1)::timestamp AT TIME ZONE 'America/New_York';

    RETURN QUERY
    SELECT reservation.id, reservation.checked_in_at
    FROM app_private.reservations AS reservation
    WHERE reservation.starts_at >= day_start
      AND reservation.starts_at < day_end
      AND reservation.status <> 'relinquished_refunded'
    ORDER BY reservation.starts_at, reservation.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.get_admin_day_view(requested_date date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    day_start timestamptz;
    day_end timestamptz;
    result jsonb;
BEGIN
    IF requested_date IS NULL THEN
        RAISE EXCEPTION 'INVALID_DATE' USING ERRCODE = 'P0001';
    END IF;

    day_start := requested_date::timestamp AT TIME ZONE 'America/New_York';
    day_end := (requested_date + 1)::timestamp AT TIME ZONE 'America/New_York';

    WITH day_slots AS (
        SELECT slot.*
        FROM app_private.reservation_slots AS slot
        WHERE slot.starts_at >= day_start
          AND slot.starts_at < day_end
    ),
    waves AS (
        SELECT DISTINCT slot.wave_starts_at
        FROM day_slots AS slot
    ),
    wave_counts AS (
        SELECT
            wave.wave_starts_at,
            occupancy.standard_count,
            occupancy.has_private
        FROM waves AS wave
        CROSS JOIN LATERAL app_private.wave_occupancy(
            wave.wave_starts_at
        ) AS occupancy
    )
    SELECT jsonb_build_object(
        'date', requested_date,
        'waves',
        COALESCE(jsonb_agg(
            jsonb_build_object(
                'wave_starts_at', wave.wave_starts_at,
                'standard_count', COALESCE(counts.standard_count, 0),
                'remaining_standard_capacity', CASE
                    WHEN COALESCE(counts.has_private, false) THEN 0
                    ELSE GREATEST(
                        4 - COALESCE(counts.standard_count, 0),
                        0
                    )
                END,
                'has_private', COALESCE(counts.has_private, false),
                'slots', (
                    SELECT COALESCE(jsonb_agg(
                        jsonb_build_object(
                            'id', slot.id,
                            'starts_at', slot.starts_at,
                            'experience', slot.experience,
                            'is_open', slot.is_open,
                            'reservations', (
                                SELECT COALESCE(jsonb_agg(
                                    jsonb_build_object(
                                        'id', reservation.id,
                                        'customer_name',
                                            reservation.customer_name,
                                        'customer_email',
                                            reservation.customer_email,
                                        'tier_type', reservation.tier_type,
                                        'vehicle_type',
                                            reservation.vehicle_type,
                                        'adult_count',
                                            reservation.adult_count,
                                        'child_count',
                                            reservation.child_count,
                                        'status', reservation.status,
                                        'payment_status',
                                            reservation.payment_status,
                                        'square_payment_id',
                                            reservation.square_payment_id,
                                        'transfer_status',
                                            reservation.transfer_status,
                                        'original_buyer_name',
                                            reservation.original_buyer_name,
                                        'original_buyer_email',
                                            reservation.original_buyer_email,
                                        'refund_status',
                                            reservation.refund_status
                                    )
                                    ORDER BY reservation.created_at
                                ), '[]'::jsonb)
                                FROM app_private.reservations AS reservation
                                WHERE reservation.slot_id = slot.id
                                  AND reservation.status
                                      <> 'relinquished_refunded'
                            )
                        )
                        ORDER BY slot.starts_at, slot.experience
                    ), '[]'::jsonb)
                    FROM day_slots AS slot
                    WHERE slot.wave_starts_at = wave.wave_starts_at
                )
            )
            ORDER BY wave.wave_starts_at
        ), '[]'::jsonb)
    ) INTO result
    FROM waves AS wave
    LEFT JOIN wave_counts AS counts
      ON counts.wave_starts_at = wave.wave_starts_at;

    RETURN COALESCE(
        result,
        jsonb_build_object('date', requested_date, 'waves', '[]'::jsonb)
    );
END;
$$;

-- Staff needs to see relinquished (refunded) rows needing attention.
CREATE OR REPLACE FUNCTION app_private.get_admin_relinquished_refunds()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
        'id', reservation.id,
        'starts_at', reservation.starts_at,
        'original_buyer_name', COALESCE(
            reservation.original_buyer_name, reservation.customer_name
        ),
        'original_buyer_email', COALESCE(
            reservation.original_buyer_email, reservation.customer_email
        ),
        'refund_status', reservation.refund_status,
        'square_refund_id', reservation.square_refund_id,
        'relinquished_at', reservation.relinquished_at
    )
    ORDER BY reservation.relinquished_at DESC
), '[]'::jsonb)
FROM app_private.reservations AS reservation
WHERE reservation.status = 'relinquished_refunded'
  AND reservation.starts_at > now() - interval '30 days';
$$;

-- ---------------------------------------------------------------------------
-- Public service-role wrappers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_manage_status(
    p_manage_token text DEFAULT NULL,
    p_claim_token text DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.get_manage_status($1, $2); $$;

CREATE OR REPLACE FUNCTION public.get_manage_link_targets(p_email text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.get_manage_link_targets($1); $$;

CREATE OR REPLACE FUNCTION public.begin_reservation_transfer(
    p_manage_token text,
    p_to_name text DEFAULT NULL,
    p_to_email text DEFAULT NULL
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.begin_reservation_transfer($1, $2, $3); $$;

CREATE OR REPLACE FUNCTION public.store_transfer_claim_token(
    p_reservation_id uuid,
    p_claim_token text
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.store_transfer_claim_token($1, $2); $$;

CREATE OR REPLACE FUNCTION public.cancel_reservation_transfer(
    p_manage_token text
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.cancel_reservation_transfer($1); $$;

CREATE OR REPLACE FUNCTION public.complete_reservation_transfer(
    p_claim_token text,
    p_name text,
    p_email text,
    p_phone text
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.complete_reservation_transfer($1, $2, $3, $4); $$;

CREATE OR REPLACE FUNCTION public.offer_spot_to_waitlist(p_manage_token text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.offer_spot_to_waitlist($1); $$;

CREATE OR REPLACE FUNCTION public.withdraw_waitlist_offer(p_manage_token text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.withdraw_waitlist_offer($1); $$;

CREATE OR REPLACE FUNCTION public.complete_waitlist_swap(
    p_new_reservation_id uuid,
    p_replaced_reservation_id uuid
) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.complete_waitlist_swap($1, $2); $$;

CREATE OR REPLACE FUNCTION public.get_pending_relinquish_refunds()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.get_pending_relinquish_refunds(); $$;

CREATE OR REPLACE FUNCTION public.mark_relinquish_refund_manual_review(
    p_reservation_id uuid,
    p_error text
) RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.mark_relinquish_refund_manual_review($1, $2); $$;

CREATE OR REPLACE FUNCTION public.get_admin_relinquished_refunds()
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = ''
AS $$ SELECT app_private.get_admin_relinquished_refunds(); $$;

REVOKE ALL ON FUNCTION public.get_manage_status(text, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_manage_link_targets(text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_reservation_transfer(text, text, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.store_transfer_claim_token(uuid, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_reservation_transfer(text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_reservation_transfer(
    text, text, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.offer_spot_to_waitlist(text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.withdraw_waitlist_offer(text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_waitlist_swap(uuid, uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_pending_relinquish_refunds()
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_relinquish_refund_manual_review(uuid, text)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_admin_relinquished_refunds()
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_manage_status(text, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.get_manage_link_targets(text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_reservation_transfer(text, text, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.store_transfer_claim_token(uuid, text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_reservation_transfer(text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_reservation_transfer(
    text, text, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.offer_spot_to_waitlist(text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_waitlist_offer(text)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_waitlist_swap(uuid, uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.get_pending_relinquish_refunds()
    TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_relinquish_refund_manual_review(
    uuid, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_relinquished_refunds()
    TO service_role;

COMMIT;
