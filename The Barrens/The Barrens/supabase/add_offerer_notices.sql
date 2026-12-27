-- Offerer notices: details for the "offer started" email, and an expiry sweep
-- that returns an unclaimed offer to a normal confirmed pass once its wave starts.

CREATE OR REPLACE FUNCTION public.get_offer_notice(requested_reservation_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
SELECT jsonb_build_object(
    'name', reservation.customer_name,
    'email', reservation.customer_email,
    'experience', reservation.experience,
    'pass_number', reservation.pass_number,
    'wave_starts_at', slot.wave_starts_at
)
FROM app_private.reservations AS reservation
JOIN app_private.reservation_slots AS slot ON slot.id = reservation.slot_id
WHERE reservation.id = requested_reservation_id
  AND reservation.status = 'offered_to_waitlist';
$function$;

CREATE OR REPLACE FUNCTION public.expire_past_waitlist_offers()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
WITH expired AS (
    UPDATE app_private.reservations AS reservation
    SET status = 'confirmed',
        offered_to_waitlist_at = NULL
    FROM app_private.reservation_slots AS slot
    WHERE slot.id = reservation.slot_id
      AND reservation.status = 'offered_to_waitlist'
      AND slot.wave_starts_at <= now()
      AND NOT EXISTS (
          SELECT 1
          FROM app_private.reservations AS claimant
          WHERE claimant.id <> reservation.id
            AND claimant.slot_id = reservation.slot_id
            AND (
                claimant.status = 'confirmed'
                OR (claimant.status = 'held' AND claimant.hold_expires_at > now())
            )
      )
    RETURNING reservation.id, reservation.customer_name, reservation.customer_email,
              reservation.experience, reservation.pass_number, slot.wave_starts_at
), logged AS (
    INSERT INTO app_private.audit_logs (event_type, entity_type, entity_id, details)
    SELECT 'reservation.waitlist_offer_expired', 'reservation', expired.id::text,
           jsonb_build_object('expired_at', now())
    FROM expired
)
SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', expired.id,
    'name', expired.customer_name,
    'email', expired.customer_email,
    'experience', expired.experience,
    'pass_number', expired.pass_number,
    'wave_starts_at', expired.wave_starts_at
)), '[]'::jsonb)
FROM expired;
$function$;

REVOKE ALL ON FUNCTION public.get_offer_notice(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_past_waitlist_offers() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_offer_notice(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.expire_past_waitlist_offers() TO service_role;
