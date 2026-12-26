BEGIN;

CREATE TABLE IF NOT EXISTS public.waitlist (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    name text NOT NULL
        CHECK (char_length(name) BETWEEN 1 AND 120),
    email text NOT NULL
        CHECK (
            email = lower(email)
            AND char_length(email) BETWEEN 3 AND 254
        ),
    pass_type text NOT NULL
        CHECK (pass_type IN ('standard', 'private')),
    target_date date NOT NULL,
    wave_time time without time zone NOT NULL,
    notified_at timestamptz,
    CONSTRAINT waitlist_unique_signup
        UNIQUE (email, pass_type, target_date, wave_time)
);

CREATE INDEX IF NOT EXISTS waitlist_target_date_pass_type
    ON public.waitlist (target_date, pass_type, wave_time, created_at);

ALTER TABLE public.waitlist ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS waitlist_admin_select ON public.waitlist;
CREATE POLICY waitlist_admin_select
ON public.waitlist
FOR SELECT
TO authenticated
USING (
    auth.jwt() -> 'app_metadata' ->> 'role' = 'admin'
    OR COALESCE(
        auth.jwt() -> 'app_metadata' -> 'roles',
        '[]'::jsonb
    ) ? 'admin'
);

DROP POLICY IF EXISTS waitlist_admin_update ON public.waitlist;
CREATE POLICY waitlist_admin_update
ON public.waitlist
FOR UPDATE
TO authenticated
USING (
    auth.jwt() -> 'app_metadata' ->> 'role' = 'admin'
    OR COALESCE(
        auth.jwt() -> 'app_metadata' -> 'roles',
        '[]'::jsonb
    ) ? 'admin'
)
WITH CHECK (
    auth.jwt() -> 'app_metadata' ->> 'role' = 'admin'
    OR COALESCE(
        auth.jwt() -> 'app_metadata' -> 'roles',
        '[]'::jsonb
    ) ? 'admin'
);

REVOKE ALL ON TABLE public.waitlist
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE ON TABLE public.waitlist TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.waitlist TO service_role;

COMMIT;
