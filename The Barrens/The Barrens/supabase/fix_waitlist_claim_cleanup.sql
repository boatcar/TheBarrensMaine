-- Closes any live waitlist claim when its offered reservation leaves the
-- offered state (withdrawn, checked in, or swapped to a replacement buyer).
BEGIN;

CREATE OR REPLACE FUNCTION app_private.close_waitlist_claims_on_offer_exit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
    UPDATE app_private.waitlist_claims
    SET status = CASE
        WHEN NEW.status = 'relinquished_refunded' THEN 'claimed'
        ELSE 'expired'
    END
    WHERE offer_reservation_id = NEW.id
      AND status = 'active';
    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.close_waitlist_claims_on_offer_exit()
    FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS close_waitlist_claims_on_offer_exit
    ON app_private.reservations;
CREATE TRIGGER close_waitlist_claims_on_offer_exit
    AFTER UPDATE OF status ON app_private.reservations
    FOR EACH ROW
    WHEN (OLD.status = 'offered_to_waitlist'
          AND NEW.status IS DISTINCT FROM 'offered_to_waitlist')
    EXECUTE FUNCTION app_private.close_waitlist_claims_on_offer_exit();

COMMIT;
