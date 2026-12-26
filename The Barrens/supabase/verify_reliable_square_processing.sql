-- Run after add_reliable_square_processing.sql. All test rows roll back.

BEGIN;

DO $$
DECLARE
    test_slot_id uuid;
    test_reservation_id uuid;
    claim_token uuid := gen_random_uuid();
    claim jsonb;
    failure_recorded boolean;
    retry_attempt_count integer;
    retry_available_at timestamptz;
    retry_error text;
BEGIN
    UPDATE app_private.reservation_email_outbox
    SET available_at = 'infinity'
    WHERE sent_at IS NULL;

    IF public.claim_square_webhook_event(
        'delayed-retry-test',
        'payment.updated',
        'payment-test',
        now() - interval '2 days',
        gen_random_uuid()
    ) <> 'claimed' THEN
        RAISE EXCEPTION 'TEST_FAILED: delayed signed retry was rejected';
    END IF;

    IF public.claim_square_webhook_event(
        'future-event-test',
        'payment.updated',
        'payment-test',
        now() + interval '6 minutes',
        gen_random_uuid()
    ) <> 'stale' THEN
        RAISE EXCEPTION 'TEST_FAILED: future-dated event was accepted';
    END IF;

    INSERT INTO app_private.reservation_slots (
        starts_at,
        wave_starts_at,
        experience,
        is_open
    ) VALUES (
        '2099-11-02 09:00:00-04',
        '2099-11-02 09:00:00-04',
        'standard',
        true
    )
    RETURNING id INTO test_slot_id;

    INSERT INTO app_private.reservations (
        slot_id,
        starts_at,
        experience,
        tier_type,
        customer_name,
        customer_email,
        adult_count,
        child_count,
        vehicle_type,
        status,
        payment_status,
        total_cents,
        hold_expires_at,
        square_payment_id
    ) VALUES (
        test_slot_id,
        '2099-11-02 09:00:00-04',
        'standard',
        'standard',
        'Reliable Email Test',
        'reliable-email@example.com',
        1,
        0,
        'car',
        'confirmed',
        'paid',
        1500,
        NULL,
        'reliable-payment-test'
    )
    RETURNING id INTO test_reservation_id;

    claim := public.claim_reservation_email_delivery(claim_token);
    IF claim->>'status' <> 'claimed'
       OR claim->>'email_type' <> 'confirmation'
       OR claim->'reservation'->>'id' <> test_reservation_id::text THEN
        RAISE EXCEPTION 'TEST_FAILED: confirmation outbox was not claimed';
    END IF;

    failure_recorded := public.fail_reservation_email_delivery(
        (claim->>'outbox_id')::uuid,
        claim_token,
        'Expected test failure'
    );
    IF NOT failure_recorded THEN
        RAISE EXCEPTION 'TEST_FAILED: email failure claim was not recorded';
    END IF;

    SELECT attempt_count, available_at, last_error
    INTO retry_attempt_count, retry_available_at, retry_error
    FROM app_private.reservation_email_outbox
    WHERE reservation_id = test_reservation_id
      AND email_type = 'confirmation';

    IF retry_attempt_count <> 1 THEN
        RAISE EXCEPTION 'TEST_FAILED: email attempt count was %',
            retry_attempt_count;
    END IF;
    IF retry_available_at <= now() THEN
        RAISE EXCEPTION 'TEST_FAILED: email retry backoff was not scheduled';
    END IF;
    IF retry_error IS DISTINCT FROM 'Expected test failure' THEN
        RAISE EXCEPTION 'TEST_FAILED: email failure reason was not stored';
    END IF;

    UPDATE app_private.reservations
    SET payment_status = 'refund_pending',
        square_refund_id = 'reliable-refund-test',
        cancellation_requested_at = now()
    WHERE id = test_reservation_id;

    IF NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(public.get_pending_square_refunds()) AS item
        WHERE item->>'refund_id' = 'reliable-refund-test'
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: pending refund was not discoverable';
    END IF;

    UPDATE app_private.reservations
    SET status = 'cancelled',
        payment_status = 'refunded'
    WHERE id = test_reservation_id;

    IF NOT EXISTS (
        SELECT 1
        FROM app_private.reservation_email_outbox
        WHERE reservation_id = test_reservation_id
          AND email_type = 'refund_completed'
          AND sent_at IS NULL
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: refund email was not enqueued';
    END IF;

    RAISE NOTICE 'PASS: reliable Square processing checks succeeded';
END;
$$;

ROLLBACK;
