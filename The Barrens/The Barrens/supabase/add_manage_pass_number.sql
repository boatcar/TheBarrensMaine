-- Expose the Private Pass number on the manage page.
DO $patch$
DECLARE
    def text;
    patched text;
BEGIN
    SELECT pg_get_functiondef('app_private.get_manage_status(text,text)'::regprocedure)
    INTO def;
    IF position('pass_number' IN def) > 0 THEN
        RETURN;
    END IF;
    patched := replace(
        def,
        '''tier_type'', r.tier_type,',
        '''tier_type'', r.tier_type, ''pass_number'', r.pass_number,');
    IF patched = def THEN
        RAISE EXCEPTION 'manage status patch anchor not found';
    END IF;
    EXECUTE patched;
END
$patch$;
