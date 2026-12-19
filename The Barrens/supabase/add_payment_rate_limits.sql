-- Fixed-window rate limiting for the payment function. Idempotent.
-- Buckets are salted SHA-256 hashes of the client IP or email; raw
-- identifiers are never stored.

BEGIN;

CREATE TABLE IF NOT EXISTS public.payment_rate_limits (
    bucket text PRIMARY KEY,
    hits integer NOT NULL DEFAULT 0 CHECK (hits >= 0),
    window_started_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS payment_rate_limits_window_started_at
    ON public.payment_rate_limits (window_started_at);

CREATE OR REPLACE FUNCTION public.consume_rate_limit(
    requested_bucket text,
    requested_max_hits integer,
    requested_window interval
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    current_hits integer;
BEGIN
    IF requested_bucket IS NULL OR char_length(requested_bucket) NOT BETWEEN 1 AND 200
       OR requested_max_hits IS NULL OR requested_max_hits < 1
       OR requested_window IS NULL OR requested_window <= interval '0' THEN
        RAISE EXCEPTION 'INVALID_RATE_LIMIT_ARGUMENTS' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.payment_rate_limits AS limits (bucket, hits, window_started_at)
    VALUES (requested_bucket, 1, now())
    ON CONFLICT (bucket) DO UPDATE
    SET hits = CASE
            WHEN limits.window_started_at + requested_window <= now() THEN 1
            ELSE limits.hits + 1
        END,
        window_started_at = CASE
            WHEN limits.window_started_at + requested_window <= now() THEN now()
            ELSE limits.window_started_at
        END
    RETURNING limits.hits INTO current_hits;

    -- Opportunistic cleanup keeps the table tiny without a scheduled job.
    IF random() < 0.02 THEN
        DELETE FROM public.payment_rate_limits
        WHERE window_started_at < now() - interval '1 day';
    END IF;

    RETURN current_hits <= requested_max_hits;
END;
$$;

ALTER TABLE public.payment_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.payment_rate_limits
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_rate_limits
    TO service_role;

REVOKE ALL ON FUNCTION public.consume_rate_limit(text, integer, interval)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, interval)
    TO service_role;

COMMIT;
