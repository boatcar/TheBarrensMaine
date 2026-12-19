-- The Barrens reservation database. Run once in a new Supabase project.
-- No dates are opened by this script.

BEGIN;

CREATE TABLE public.reservation_slots (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    starts_at timestamptz NOT NULL,
    wave_starts_at timestamptz NOT NULL,
    experience text NOT NULL CHECK (experience IN ('standard', 'private')),
    is_open boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (starts_at >= wave_starts_at AND starts_at < wave_starts_at + interval '2 hours'),
    CHECK (experience <> 'private' OR starts_at = wave_starts_at),
    UNIQUE (starts_at, experience),
    UNIQUE (id, starts_at, experience)
);

CREATE TABLE public.reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    slot_id uuid NOT NULL,
    starts_at timestamptz NOT NULL,
    experience text NOT NULL,
    customer_name text NOT NULL
        CHECK (char_length(btrim(customer_name)) BETWEEN 1 AND 120),
    customer_email text NOT NULL
        CHECK (
            char_length(btrim(customer_email)) BETWEEN 3 AND 254
            AND position('@' IN customer_email) > 1
        ),
    adult_count integer NOT NULL CHECK (adult_count BETWEEN 1 AND 8),
    child_count integer NOT NULL CHECK (child_count BETWEEN 0 AND 7),
    vehicle_type text NOT NULL CHECK (vehicle_type IN ('car', 'suv', 'minivan')),
    status text NOT NULL DEFAULT 'held'
        CHECK (status IN ('held', 'confirmed', 'cancelled', 'expired', 'payment_issue')),
    payment_status text NOT NULL DEFAULT 'unpaid'
        CHECK (payment_status IN (
            'unpaid',
            'paid',
            'refund_pending',
            'partially_refunded',
            'refunded'
        )),
    total_cents integer NOT NULL,
    hold_expires_at timestamptz,
    square_payment_id text UNIQUE,
    square_receipt_url text,
    square_payment_updated_at timestamptz,
    square_refund_id text,
    square_refund_updated_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (slot_id, starts_at, experience)
        REFERENCES public.reservation_slots (id, starts_at, experience)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT reservations_party_size_by_vehicle CHECK (
        adult_count + child_count <= CASE
            WHEN experience = 'standard' AND vehicle_type IN ('suv', 'minivan') THEN 8
            ELSE 5
        END
    ),
    CHECK (
        total_cents = CASE
            WHEN experience = 'private' THEN 30000
            ELSE adult_count * 1500
        END
    ),
    CHECK (status <> 'held' OR hold_expires_at IS NOT NULL),
    CONSTRAINT reservations_confirmed_payment_state CHECK (
        status <> 'confirmed'
        OR payment_status IN ('paid', 'refund_pending', 'partially_refunded')
    )
);

CREATE UNIQUE INDEX reservations_one_active_booking_per_slot
    ON public.reservations (slot_id)
    WHERE status IN ('held', 'confirmed');

CREATE INDEX reservations_start_status
    ON public.reservations (starts_at, status);

CREATE UNIQUE INDEX reservations_square_refund_id_unique
    ON public.reservations (square_refund_id)
    WHERE square_refund_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.create_reservation_hold(
    requested_slot_id uuid,
    requested_customer_name text,
    requested_customer_email text,
    requested_adult_count integer,
    requested_child_count integer,
    requested_vehicle_type text
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    requested_slot public.reservation_slots;
    new_reservation public.reservations;
    requested_total_cents integer;
BEGIN
    SELECT *
    INTO requested_slot
    FROM public.reservation_slots
    WHERE id = requested_slot_id
    FOR UPDATE;

    IF requested_slot.id IS NULL OR NOT requested_slot.is_open THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended(requested_slot.wave_starts_at::text, 0)
    );

    UPDATE public.reservations AS reservation
    SET status = 'expired'
    FROM public.reservation_slots AS slot
    WHERE reservation.slot_id = slot.id
      AND slot.wave_starts_at = requested_slot.wave_starts_at
      AND reservation.status = 'held'
      AND reservation.hold_expires_at <= now();

    IF requested_slot.experience = 'private' THEN
        IF EXISTS (
            SELECT 1
            FROM public.reservations AS reservation
            JOIN public.reservation_slots AS slot ON slot.id = reservation.slot_id
            WHERE slot.wave_starts_at = requested_slot.wave_starts_at
              AND reservation.status IN ('held', 'confirmed')
        ) THEN
            RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
        END IF;
        requested_total_cents := 30000;
    ELSE
        IF EXISTS (
            SELECT 1
            FROM public.reservations AS reservation
            JOIN public.reservation_slots AS slot ON slot.id = reservation.slot_id
            WHERE slot.wave_starts_at = requested_slot.wave_starts_at
              AND reservation.status IN ('held', 'confirmed')
              AND (slot.experience = 'private' OR slot.id = requested_slot.id)
        ) THEN
            RAISE EXCEPTION 'SLOT_UNAVAILABLE' USING ERRCODE = 'P0001';
        END IF;
        requested_total_cents := requested_adult_count * 1500;
    END IF;

    INSERT INTO public.reservations (
        slot_id,
        starts_at,
        experience,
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
        btrim(requested_customer_name),
        lower(btrim(requested_customer_email)),
        requested_adult_count,
        requested_child_count,
        requested_vehicle_type,
        requested_total_cents,
        now() + interval '31 minutes'
    )
    RETURNING * INTO new_reservation;

    RETURN new_reservation;
END;
$$;

ALTER TABLE public.reservation_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.reservation_slots, public.reservations
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.reservation_slots, public.reservations
    TO service_role;

REVOKE ALL ON FUNCTION public.create_reservation_hold(uuid, text, text, integer, integer, text)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_reservation_hold(uuid, text, text, integer, integer, text)
    TO service_role;

COMMIT;
