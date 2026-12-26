-- Run after add_upick_alerts.sql. All test rows roll back.

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_class
        WHERE oid = 'public.upick_alerts'::regclass AND relrowsecurity
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: upick_alerts RLS is not enabled';
    END IF;

    IF EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'upick_alerts'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: upick_alerts must have no policies';
    END IF;

    IF has_table_privilege('anon', 'public.upick_alerts', 'SELECT')
       OR has_table_privilege('anon', 'public.upick_alerts', 'INSERT')
       OR has_table_privilege('authenticated', 'public.upick_alerts', 'SELECT')
       OR has_table_privilege('authenticated', 'public.upick_alerts', 'INSERT') THEN
        RAISE EXCEPTION 'TEST_FAILED: public roles can access upick_alerts';
    END IF;

    INSERT INTO public.upick_alerts (email, pass_type, preferred_date)
    VALUES ('alerts-test@example.com', 'standard', NULL);

    BEGIN
        INSERT INTO public.upick_alerts (email, pass_type, preferred_date)
        VALUES ('alerts-test@example.com', 'standard', NULL);
        RAISE EXCEPTION 'TEST_FAILED: duplicate any-date signup was accepted';
    EXCEPTION
        WHEN unique_violation THEN NULL;
    END;

    INSERT INTO public.upick_alerts (email, pass_type, preferred_date)
    VALUES ('alerts-test@example.com', 'standard', '2099-08-02');

    BEGIN
        INSERT INTO public.upick_alerts (email, pass_type, preferred_date)
        VALUES ('alerts-test@example.com', 'standard', '2099-08-02');
        RAISE EXCEPTION 'TEST_FAILED: duplicate dated signup was accepted';
    EXCEPTION
        WHEN unique_violation THEN NULL;
    END;

    RAISE NOTICE 'PASS: U Pick alerts checks succeeded';
END;
$$;

ROLLBACK;
