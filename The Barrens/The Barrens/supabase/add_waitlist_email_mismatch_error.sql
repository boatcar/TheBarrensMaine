-- Report a claimed waitlist spot being booked with a different email as its own
-- error instead of a generic "no longer available".
DO $patch$
DECLARE
    fn regprocedure;
    def text;
    patched text;
BEGIN
    SELECT p.oid::regprocedure, pg_get_functiondef(p.oid) INTO fn, def
    FROM pg_proc AS p
    WHERE p.pronamespace = 'app_private'::regnamespace
      AND pg_get_functiondef(p.oid) LIKE '%waitlist_lock_blocks(offered.id, requested_customer_email)%'
    LIMIT 1;
    IF fn IS NULL THEN
        RAISE EXCEPTION 'hold function not found';
    END IF;
    IF position('WAITLIST_EMAIL_MISMATCH' IN def) > 0 THEN
        RETURN;
    END IF;
    patched := regexp_replace(
        def,
        '(waitlist_lock_blocks\(offered\.id, requested_customer_email\) THEN\s+RAISE EXCEPTION )''SLOT_UNAVAILABLE''',
        '\1''WAITLIST_EMAIL_MISMATCH''');
    IF patched = def THEN
        RAISE EXCEPTION 'hold patch anchor not found';
    END IF;
    EXECUTE patched;
END
$patch$;
