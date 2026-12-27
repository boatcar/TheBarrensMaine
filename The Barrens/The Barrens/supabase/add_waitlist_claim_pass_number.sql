-- Expose the offered pass number so a waitlist claimant sees the number they inherit.
CREATE OR REPLACE FUNCTION app_private.get_waitlist_claim(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    claim app_private.waitlist_claims;
    offer app_private.reservations;
    slot app_private.reservation_slots;
BEGIN
    BEGIN
        SELECT * INTO claim
        FROM app_private.waitlist_claims
        WHERE token = p_token::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
        RETURN NULL;
    END;
    IF claim.id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT * INTO offer
    FROM app_private.reservations WHERE id = claim.offer_reservation_id;
    SELECT * INTO slot
    FROM app_private.reservation_slots WHERE id = offer.slot_id;

    RETURN jsonb_build_object(
        'active',
            claim.status = 'active' AND claim.expires_at > now()
            AND offer.status = 'offered_to_waitlist'
            AND slot.wave_starts_at > now(),
        'claim_status', claim.status,
        'slot_id', slot.id,
        'starts_at', slot.starts_at,
        'wave_starts_at', slot.wave_starts_at,
        'experience', slot.experience,
        'expires_at', claim.expires_at,
        'pass_number', offer.pass_number
    );
END;
$function$;
