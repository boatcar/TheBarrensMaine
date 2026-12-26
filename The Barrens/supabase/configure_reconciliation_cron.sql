-- Run after storing these three Vault secrets:
--   reconciliation_function_url
--   reconciliation_function_jwt      (service-role JWT)
--   reconciliation_secret            (matches RECONCILIATION_SECRET)

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE OR REPLACE FUNCTION app_private.invoke_square_reconciliation()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    function_url text;
    function_jwt text;
    function_secret text;
    request_id bigint;
BEGIN
    SELECT decrypted_secret INTO function_url
    FROM vault.decrypted_secrets
    WHERE name = 'reconciliation_function_url';

    SELECT decrypted_secret INTO function_jwt
    FROM vault.decrypted_secrets
    WHERE name = 'reconciliation_function_jwt';

    SELECT decrypted_secret INTO function_secret
    FROM vault.decrypted_secrets
    WHERE name = 'reconciliation_secret';

    IF function_url IS NULL OR function_jwt IS NULL OR function_secret IS NULL THEN
        RAISE EXCEPTION 'RECONCILIATION_VAULT_SECRETS_MISSING'
            USING ERRCODE = 'P0001';
    END IF;

    SELECT net.http_post(
        url := function_url,
        headers := jsonb_build_object(
            'Authorization', 'Bearer ' || function_jwt,
            'Content-Type', 'application/json',
            'x-reconciliation-secret', function_secret
        ),
        body := '{}'::jsonb,
        timeout_milliseconds := 55000
    )
    INTO request_id;

    RETURN request_id;
END;
$$;

REVOKE ALL ON FUNCTION app_private.invoke_square_reconciliation()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.invoke_square_reconciliation()
    TO service_role;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM cron.job
        WHERE jobname = 'daily-square-reconciliation'
    ) THEN
        PERFORM cron.unschedule('daily-square-reconciliation');
    END IF;
    IF EXISTS (
        SELECT 1 FROM cron.job
        WHERE jobname = 'square-reconciliation'
    ) THEN
        PERFORM cron.unschedule('square-reconciliation');
    END IF;
    PERFORM cron.schedule(
        'square-reconciliation',
        '*/5 * * * *',
        'SELECT app_private.invoke_square_reconciliation();'
    );
END;
$$;
