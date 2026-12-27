-- One-click "leave the waitlist" link for queue emails.
ALTER TABLE public.waitlist
    ADD COLUMN IF NOT EXISTS leave_token uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_leave_token ON public.waitlist (leave_token);

CREATE OR REPLACE FUNCTION public.leave_waitlist(p_token uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
    leaving_email text;
BEGIN
    SELECT lower(btrim(email)) INTO leaving_email
    FROM public.waitlist WHERE leave_token = p_token;
    IF leaving_email IS NULL THEN
        RETURN false;
    END IF;

    UPDATE app_private.waitlist_claims
    SET status = 'forfeited'
    WHERE status = 'active'
      AND waitlist_id IN (
          SELECT id FROM public.waitlist WHERE lower(btrim(email)) = leaving_email
      );

    DELETE FROM public.waitlist WHERE lower(btrim(email)) = leaving_email;
    RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.leave_waitlist(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.leave_waitlist(uuid) TO service_role;

CREATE OR REPLACE FUNCTION app_private.get_pending_waitlist_claim_emails()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
        'claim_id', claim.id,
        'token', claim.token,
        'email', claim.email,
        'name', waiting.name,
        'leave_token', waiting.leave_token,
        'experience', offer.experience,
        'wave_starts_at', slot.wave_starts_at,
        'expires_at', claim.expires_at
    )
    ORDER BY claim.created_at
), '[]'::jsonb)
FROM app_private.waitlist_claims AS claim
JOIN app_private.reservations AS offer ON offer.id = claim.offer_reservation_id
JOIN app_private.reservation_slots AS slot ON slot.id = offer.slot_id
LEFT JOIN public.waitlist AS waiting ON waiting.id = claim.waitlist_id
WHERE claim.status = 'active'
  AND claim.emailed_at IS NULL
  AND claim.expires_at > now()
  AND offer.status = 'offered_to_waitlist';
$$;