-- Run after add_payment_rate_limits.sql.
-- All test buckets are rolled back at the end.

BEGIN;

DO $$
DECLARE
    attempt integer;
    allowed boolean;
BEGIN
    -- Three attempts are allowed, the fourth is refused.
    FOR attempt IN 1..3 LOOP
        allowed := public.consume_rate_limit('verify:ip', 3, interval '10 minutes');
        IF NOT allowed THEN
            RAISE EXCEPTION 'Attempt % should have been allowed', attempt;
        END IF;
    END LOOP;

    allowed := public.consume_rate_limit('verify:ip', 3, interval '10 minutes');
    IF allowed THEN
        RAISE EXCEPTION 'Fourth attempt should have been refused';
    END IF;

    -- Separate buckets are independent.
    allowed := public.consume_rate_limit('verify:email', 3, interval '10 minutes');
    IF NOT allowed THEN
        RAISE EXCEPTION 'Independent bucket should have been allowed';
    END IF;

    -- An expired window resets the counter.
    UPDATE app_private.payment_rate_limits
    SET window_started_at = now() - interval '11 minutes'
    WHERE bucket = 'verify:ip';

    allowed := public.consume_rate_limit('verify:ip', 3, interval '10 minutes');
    IF NOT allowed THEN
        RAISE EXCEPTION 'Expired window should have reset the counter';
    END IF;

    IF (SELECT hits FROM app_private.payment_rate_limits WHERE bucket = 'verify:ip') <> 1 THEN
        RAISE EXCEPTION 'Counter should restart at 1 after the window expires';
    END IF;

    -- Invalid arguments are rejected.
    BEGIN
        PERFORM public.consume_rate_limit('verify:bad', 0, interval '10 minutes');
        RAISE EXCEPTION 'Zero max hits should have been rejected';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'INVALID_RATE_LIMIT_ARGUMENTS' THEN
                RAISE;
            END IF;
    END;

    RAISE NOTICE 'PASS: payment rate limit checks succeeded';
END;
$$;

ROLLBACK;
