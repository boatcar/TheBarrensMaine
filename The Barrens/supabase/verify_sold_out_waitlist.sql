-- Run after add_sold_out_waitlist.sql. All test rows roll back.

BEGIN;

DO $$
DECLARE
    test_id uuid;
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_class
        WHERE oid = 'public.waitlist'::regclass
          AND relrowsecurity
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: waitlist RLS is not enabled';
    END IF;

    IF has_table_privilege('anon', 'public.waitlist', 'INSERT')
       OR has_table_privilege('authenticated', 'public.waitlist', 'INSERT')
       OR NOT has_table_privilege('authenticated', 'public.waitlist', 'SELECT')
       OR NOT has_table_privilege('authenticated', 'public.waitlist', 'UPDATE') THEN
        RAISE EXCEPTION 'TEST_FAILED: waitlist grants are incorrect';
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'waitlist'
          AND policyname = 'waitlist_admin_select'
          AND roles = ARRAY['authenticated']::name[]
    ) OR NOT EXISTS (
        SELECT 1
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'waitlist'
          AND policyname = 'waitlist_admin_update'
          AND roles = ARRAY['authenticated']::name[]
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: waitlist admin policies are missing';
    END IF;

    INSERT INTO public.waitlist (
        name,
        email,
        pass_type,
        target_date,
        wave_time
    ) VALUES (
        'Waitlist Test',
        'waitlist-test@example.com',
        'standard',
        '2099-08-02',
        '09:00'
    )
    RETURNING id INTO test_id;

    BEGIN
        INSERT INTO public.waitlist (
            name,
            email,
            pass_type,
            target_date,
            wave_time
        ) VALUES (
            'Duplicate Test',
            'waitlist-test@example.com',
            'standard',
            '2099-08-02',
            '09:00'
        );
        RAISE EXCEPTION 'TEST_FAILED: duplicate signup was accepted';
    EXCEPTION
        WHEN unique_violation THEN
            NULL;
    END;

    UPDATE public.waitlist
    SET notified_at = now()
    WHERE id = test_id;

    IF NOT EXISTS (
        SELECT 1
        FROM public.waitlist
        WHERE id = test_id
          AND notified_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: waitlist notification update failed';
    END IF;

    RAISE NOTICE 'PASS: sold-out waitlist checks succeeded';
END;
$$;

ROLLBACK;
