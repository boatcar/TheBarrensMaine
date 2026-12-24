-- Draft pgTAP checks for a local Supabase test database.
-- Run only against a disposable local database after all migrations are applied.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(18);

SELECT is(
    to_regclass('public.reservations'),
    NULL::regclass,
    'reservations is not exposed in the public schema'
);

SELECT is(
    to_regclass('public.reservation_slots'),
    NULL::regclass,
    'reservation slots are not exposed in the public schema'
);

SELECT ok(
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'app_private.reservations'::regclass),
    'RLS is enabled on reservations'
);

SELECT ok(
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'app_private.reservation_slots'::regclass),
    'RLS is enabled on reservation slots'
);

SELECT ok(
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'app_private.processed_webhooks'::regclass),
    'RLS is enabled on processed webhooks'
);

SELECT is(
    (
        SELECT count(*)::integer
        FROM information_schema.role_table_grants
        WHERE table_schema = 'app_private'
          AND grantee = 'anon'
    ),
    0,
    'anon has no grants on app_private tables'
);

SELECT is(
    (
        SELECT count(*)::integer
        FROM information_schema.role_table_grants
        WHERE table_schema = 'app_private'
          AND grantee = 'authenticated'
    ),
    0,
    'authenticated has no grants on app_private tables'
);

SELECT ok(
    NOT has_schema_privilege('anon', 'app_private', 'USAGE'),
    'anon cannot use app_private'
);

SELECT ok(
    NOT has_schema_privilege('authenticated', 'app_private', 'USAGE'),
    'authenticated cannot use app_private'
);

SELECT ok(
    NOT has_function_privilege(
        'anon',
        'public.get_admin_day_view(date)',
        'EXECUTE'
    ),
    'anon cannot execute the admin day-view RPC'
);

SELECT ok(
    NOT has_function_privilege(
        'authenticated',
        'public.get_admin_day_view(date)',
        'EXECUTE'
    ),
    'authenticated cannot execute the admin day-view RPC'
);

SELECT ok(
    NOT has_function_privilege(
        'anon',
        'public.create_reservation_hold(uuid,text,text,text,integer,integer,text,text,text)',
        'EXECUTE'
    ),
    'anon cannot invoke reservation hold creation directly'
);

SELECT ok(
    NOT has_function_privilege(
        'authenticated',
        'public.create_reservation_hold(uuid,text,text,text,integer,integer,text,text,text)',
        'EXECUTE'
    ),
    'authenticated cannot invoke reservation hold creation directly'
);

SELECT ok(
    has_function_privilege(
        'service_role',
        'public.create_reservation_hold(uuid,text,text,text,integer,integer,text,text,text)',
        'EXECUTE'
    ),
    'service_role can execute reservation hold creation'
);

SELECT ok(
    COALESCE(
        (
            SELECT reloptions @> ARRAY['security_invoker=true']
            FROM pg_class
            WHERE oid = 'app_public.available_slots_view'::regclass
        ),
        false
    ),
    'the available-slots view uses security_invoker'
);

SELECT is(
    (
        SELECT count(*)::integer
        FROM pg_policies
        WHERE schemaname IN ('public', 'app_public', 'app_private')
          AND (
              trim(COALESCE(qual, '')) IN ('true', '(true)')
              OR trim(COALESCE(with_check, '')) IN ('true', '(true)')
          )
    ),
    0,
    'no audited policy grants unconditional access'
);

SELECT is(
    (
        SELECT count(*)::integer
        FROM pg_proc AS routine
        JOIN pg_namespace AS namespace ON namespace.oid = routine.pronamespace
        WHERE namespace.nspname IN ('public', 'app_private')
          AND routine.prosecdef
          AND NOT EXISTS (
              SELECT 1
              FROM unnest(COALESCE(routine.proconfig, ARRAY[]::text[])) AS setting
              WHERE setting LIKE 'search_path=%'
          )
    ),
    0,
    'every audited SECURITY DEFINER function pins search_path'
);

SELECT ok(
    has_schema_privilege('service_role', 'app_private', 'USAGE'),
    'service_role can use app_private'
);

SELECT * FROM finish();

ROLLBACK;
