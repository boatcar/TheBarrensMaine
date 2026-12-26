-- Publishes the limited Private Pass presale count (claimed of 20) with the
-- public availability payload. The cap itself is enforced in
-- app_private.create_reservation_hold; this only exposes the number.
CREATE OR REPLACE FUNCTION public.get_reservation_availability()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
SELECT app_private.get_availability() || jsonb_build_object(
    'privatePresaleLimit', 20,
    'privatePresaleClaimed', (
        SELECT least(20, count(*))
        FROM app_private.reservations
        WHERE tier_type = 'private_presale'
          AND (
              status = 'confirmed'
              OR (status = 'held' AND hold_expires_at > now())
          )
    )
);
$$;
