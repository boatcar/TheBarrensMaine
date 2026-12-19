-- Applies the finalized 2027 reservation rules to an already-hardened project.

BEGIN;

DO $$
DECLARE
    constraint_to_drop record;
BEGIN
    FOR constraint_to_drop IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'app_private.foundation_ledger'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%allocation_cents%'
    LOOP
        EXECUTE format(
            'ALTER TABLE app_private.foundation_ledger DROP CONSTRAINT %I',
            constraint_to_drop.conname
        );
    END LOOP;
END;
$$;

ALTER TABLE app_private.foundation_ledger
    ALTER COLUMN allocation_cents DROP NOT NULL;

ALTER TABLE app_private.pricing_tiers
    ADD COLUMN IF NOT EXISTS expires_at timestamptz;

DO $$
DECLARE
    constraint_to_drop record;
BEGIN
    FOR constraint_to_drop IN
        SELECT constraint_name
        FROM information_schema.constraint_column_usage
        WHERE table_schema = 'app_private'
          AND table_name = 'pricing_tiers'
          AND column_name = 'tier_type'
    LOOP
        IF EXISTS (
            SELECT 1
            FROM information_schema.table_constraints
            WHERE constraint_schema = 'app_private'
              AND table_name = 'pricing_tiers'
              AND constraint_name = constraint_to_drop.constraint_name
              AND constraint_type = 'CHECK'
        ) THEN
            EXECUTE format(
                'ALTER TABLE app_private.pricing_tiers DROP CONSTRAINT %I',
                constraint_to_drop.constraint_name
            );
        END IF;
    END LOOP;
END;
$$;

DELETE FROM app_private.pricing_tiers
WHERE tier_type IN ('fresh_berries', 'frozen_berries');

ALTER TABLE app_private.pricing_tiers
    DROP CONSTRAINT IF EXISTS pricing_tiers_reservation_tier_check,
    ADD CONSTRAINT pricing_tiers_reservation_tier_check CHECK (
        tier_type IN (
            'standard',
            'youth',
            'private_presale',
            'private_standard'
        )
    );

INSERT INTO app_private.pricing_tiers (
    tier_type,
    unit_amount_cents,
    expires_at
)
VALUES
    ('standard', 1500, NULL),
    ('youth', 0, NULL),
    (
        'private_presale',
        25000,
        '2027-06-01T00:00:00-04:00'::timestamptz
    ),
    ('private_standard', 30000, NULL)
ON CONFLICT (tier_type) DO UPDATE
SET unit_amount_cents = EXCLUDED.unit_amount_cents,
    currency = 'USD',
    is_active = true,
    expires_at = EXCLUDED.expires_at;

ALTER TABLE app_private.reservations
    DROP CONSTRAINT IF EXISTS reservations_private_party_limit,
    DROP CONSTRAINT IF EXISTS reservations_party_size_by_vehicle;

ALTER TABLE app_private.reservations
    ADD CONSTRAINT reservations_party_size_by_vehicle CHECK (
        CASE
            WHEN tier_type = 'standard'
                 AND vehicle_type IN ('car', 'unspecified')
                THEN adult_count + child_count <= 5
            WHEN tier_type = 'standard'
                 AND vehicle_type IN ('suv', 'minivan')
                THEN adult_count + child_count <= 8
            WHEN tier_type IN ('private_standard', 'private_presale')
                THEN adult_count <= 5
                     AND adult_count + child_count <= 8
            ELSE false
        END
    );

DO $$
DECLARE
    legacy_constraint record;
BEGIN
    FOR legacy_constraint IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'app_private.reservations'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%payment_status%'
    LOOP
        EXECUTE format(
            'ALTER TABLE app_private.reservations DROP CONSTRAINT %I',
            legacy_constraint.conname
        );
    END LOOP;
END;
$$;

ALTER TABLE app_private.reservations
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
        OR payment_status IN ('paid', 'refund_pending', 'partially_refunded')
    );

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
      AND is_active = true
      AND (expires_at IS NULL OR expires_at > now());

    IF tier_price IS NULL THEN
        RAISE EXCEPTION 'TIER_NOT_AVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    expected_total := CASE
        WHEN NEW.tier_type = 'standard'
            THEN tier_price * NEW.adult_count
        ELSE tier_price
    END;

    IF NEW.total_cents IS DISTINCT FROM expected_total THEN
        RAISE EXCEPTION 'INVALID_RESERVATION_PRICE' USING ERRCODE = 'P0001';
    END IF;

    RETURN NEW;
END;
$$;

DROP FUNCTION IF EXISTS public.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
);
DROP FUNCTION IF EXISTS public.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text
);
DROP FUNCTION IF EXISTS app_private.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
);
DROP FUNCTION IF EXISTS app_private.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text
);

CREATE FUNCTION app_private.create_reservation_hold(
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

    SELECT
        count(*) FILTER (WHERE reservation.tier_type = 'standard'),
        COALESCE(bool_or(
            reservation.tier_type IN ('private_standard', 'private_presale')
        ), false)
    INTO active_standard_count, has_active_private
    FROM app_private.reservations AS reservation
    JOIN app_private.reservation_slots AS slot
      ON slot.id = reservation.slot_id
    WHERE slot.wave_starts_at = requested_slot.wave_starts_at
      AND reservation.status IN ('held', 'confirmed');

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
    ELSIF has_active_private OR active_standard_count > 0 THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    IF requested_tier_type = 'private_presale' THEN
        PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtextextended('private_presale_global_cap', 0)
        );

        IF (
            SELECT count(*)
            FROM app_private.reservations
            WHERE tier_type = 'private_presale'
              AND status IN ('held', 'confirmed')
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
        hold_expires_at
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
        now() + interval '10 minutes'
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
            'expires_at', new_reservation.hold_expires_at
        )
    );

    RETURN new_reservation;
END;
$$;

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
wave_occupancy AS (
    SELECT
        wave_starts_at,
        count(*) FILTER (WHERE tier_type = 'standard') AS standard_count,
        COALESCE(bool_or(
            tier_type IN ('private_standard', 'private_presale')
        ), false) AS has_private
    FROM active_reservations
    GROUP BY wave_starts_at
),
available_slots AS (
    SELECT slot.*
    FROM app_private.reservation_slots AS slot
    LEFT JOIN wave_occupancy AS occupancy
      ON occupancy.wave_starts_at = slot.wave_starts_at
    WHERE slot.is_open = true
      AND slot.starts_at >= now()
      AND (
          (
              slot.experience = 'standard'
              AND NOT COALESCE(occupancy.has_private, false)
              AND COALESCE(occupancy.standard_count, 0) < 4
              AND NOT EXISTS (
                  SELECT 1
                  FROM active_reservations AS active
                  WHERE active.slot_id = slot.id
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
    SELECT wave_starts_at
    FROM wave_occupancy
    WHERE has_private
)
SELECT jsonb_build_object(
    'slots',
    COALESCE((
        SELECT jsonb_agg(
            jsonb_build_object(
                'id', id,
                'starts_at', starts_at,
                'wave_starts_at', wave_starts_at,
                'experience', experience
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
    'privatePresaleExpiresAt',
    (
        SELECT expires_at
        FROM app_private.pricing_tiers
        WHERE tier_type = 'private_presale'
          AND is_active = true
    )
);
$$;

CREATE OR REPLACE FUNCTION app_private.begin_reservation_payment(
    requested_reservation_id uuid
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
    SET hold_expires_at = now() + interval '30 minutes'
    WHERE id = requested_reservation_id
      AND status = 'held'
      AND payment_status = 'unpaid'
      AND hold_expires_at > now();
    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    RETURN affected_rows = 1;
END;
$$;

CREATE OR REPLACE FUNCTION app_private.preserve_payment_hold(
    requested_reservation_id uuid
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
    SET hold_expires_at = GREATEST(
        hold_expires_at,
        now() + interval '30 minutes'
    )
    WHERE id = requested_reservation_id
      AND status = 'held'
      AND payment_status = 'unpaid';
    GET DIAGNOSTICS affected_rows = ROW_COUNT;
    RETURN affected_rows = 1;
END;
$$;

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
            SELECT
                count(*) FILTER (
                    WHERE reservation.tier_type = 'standard'
                ),
                COALESCE(bool_or(
                    reservation.tier_type IN (
                        'private_standard',
                        'private_presale'
                    )
                ), false)
            INTO active_standard_count, has_active_private
            FROM app_private.reservations AS reservation
            JOIN app_private.reservation_slots AS slot
              ON slot.id = reservation.slot_id
            WHERE reservation.id <> current_reservation.id
              AND slot.wave_starts_at = reservation_slot.wave_starts_at
              AND (
                  reservation.status = 'confirmed'
                  OR (
                      reservation.status = 'held'
                      AND reservation.hold_expires_at > now()
                  )
              );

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
                ELSE has_active_private OR active_standard_count > 0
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
            WHEN completed_refund_total >= total_cents THEN 'cancelled'
            ELSE status
        END,
        payment_status = CASE
            WHEN completed_refund_total >= total_cents THEN 'refunded'
            WHEN has_pending_refund THEN 'refund_pending'
            WHEN completed_refund_total > 0 THEN 'partially_refunded'
            ELSE 'paid'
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

CREATE OR REPLACE FUNCTION public.begin_reservation_payment(
    requested_reservation_id uuid
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.begin_reservation_payment(requested_reservation_id);
$$;

CREATE FUNCTION public.create_reservation_hold(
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
RETURNS TABLE (
    id uuid,
    total_cents integer,
    customer_email text,
    tier_type text,
    hold_expires_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
WITH created AS (
    SELECT app_private.create_reservation_hold(
        requested_slot_id,
        requested_tier_type,
        requested_customer_name,
        requested_customer_email,
        requested_adult_count,
        requested_child_count,
        requested_vehicle_type,
        requested_invite_jti,
        requested_invite_email
    ) AS reservation
)
SELECT
    (reservation).id,
    (reservation).total_cents,
    (reservation).customer_email,
    (reservation).tier_type,
    (reservation).hold_expires_at
FROM created;
$$;

DROP TABLE IF EXISTS app_private.square_webhook_events;

REVOKE ALL ON FUNCTION app_private.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.begin_reservation_payment(uuid)
    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_reservation_payment(uuid)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION app_private.begin_reservation_payment(uuid)
    TO service_role;
GRANT EXECUTE ON FUNCTION public.create_reservation_hold(
    uuid, text, text, text, integer, integer, text, text, text
) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_reservation_payment(uuid)
    TO service_role;

COMMIT;
