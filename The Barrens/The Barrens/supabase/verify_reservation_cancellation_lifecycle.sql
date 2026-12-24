BEGIN;

DO $$
BEGIN
    IF to_regprocedure('public.get_managed_reservation(text)') IS NULL
       OR to_regprocedure(
           'public.begin_reservation_refund(uuid,text,uuid,text,text)'
       ) IS NULL THEN
        RAISE EXCEPTION 'TEST_FAILED: cancellation functions are missing';
    END IF;
    IF has_function_privilege(
        'anon',
        'public.begin_reservation_refund(uuid,text,uuid,text,text)',
        'EXECUTE'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: anon can invoke refund RPC directly';
    END IF;
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'app_private'
          AND table_name = 'reservations'
          AND column_name = 'manage_token_hash'
          AND data_type = 'bytea'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: manage token hash column is missing';
    END IF;
END;
$$;

ROLLBACK;

DO $$ BEGIN
    RAISE NOTICE 'PASS: reservation cancellation lifecycle checks succeeded';
END $$;
