BEGIN;

-- Opt-in alert list for new U Pick availability. Separate from public.waitlist,
-- which tracks per-wave sold-out signups.
CREATE TABLE IF NOT EXISTS public.upick_alerts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL
        CHECK (
            email = lower(btrim(email))
            AND char_length(email) BETWEEN 3 AND 254
        ),
    pass_type text NOT NULL
        CHECK (pass_type IN ('standard', 'private')),
    preferred_date date,
    status text NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'unsubscribed')),
    unsubscribe_token uuid NOT NULL DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_notified_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS upick_alerts_unique_signup
    ON public.upick_alerts (
        lower(btrim(email)),
        pass_type,
        COALESCE(preferred_date, date '1900-01-01')
    );

CREATE UNIQUE INDEX IF NOT EXISTS upick_alerts_unsubscribe_token
    ON public.upick_alerts (unsubscribe_token);

CREATE INDEX IF NOT EXISTS upick_alerts_active_lookup
    ON public.upick_alerts (pass_type, preferred_date)
    WHERE status = 'active';

-- Zero-trust: RLS on with no anon/authenticated policies. Every read and write
-- goes through Edge Functions using the service role.
ALTER TABLE public.upick_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.upick_alerts
    FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.upick_alerts
    TO service_role;

COMMIT;
