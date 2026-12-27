-- Offered (waitlist) passes still occupy their wave: admin rescheduling must
-- not move another booking into a wave while a waitlist claim is pending.
DO $patch$
DECLARE
    fn_def text;
    patched text;
BEGIN
    SELECT pg_get_functiondef('app_private.reschedule_reservation(uuid, uuid, uuid, text)'::regprocedure)
    INTO fn_def;
    patched := replace(
        fn_def,
        'reservation.status IN (''held'', ''confirmed'')',
        'reservation.status IN (''held'', ''confirmed'', ''offered_to_waitlist'')'
    );
    IF patched = fn_def THEN
        RAISE EXCEPTION 'reschedule_reservation patch did not apply';
    END IF;
    EXECUTE patched;

    SELECT pg_get_functiondef('app_private.get_admin_reschedule_slots(uuid)'::regprocedure)
    INTO fn_def;
    patched := replace(
        fn_def,
        'WHERE reservation.status = ''confirmed''',
        'WHERE reservation.status IN (''confirmed'', ''offered_to_waitlist'')'
    );
    IF patched = fn_def THEN
        RAISE EXCEPTION 'get_admin_reschedule_slots patch did not apply';
    END IF;
    EXECUTE patched;
END
$patch$;
