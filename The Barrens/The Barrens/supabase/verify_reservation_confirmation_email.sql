-- Run after add_reservation_confirmation_email.sql. All test rows roll back.

BEGIN;

DO $$
DECLARE
    test_slot_id uuid;
    test_reservation_id uuid;
    first_claim_token uuid := gen_random_uuid();
    second_claim_token uuid := gen_random_uuid();
    claim jsonb;
    completed boolean;
BEGIN
    INSERT INTO app_private.reservation_slots (
        starts_at,
        wave_starts_at,
        experience,
        is_open
    ) VALUES (
        '2099-10-05 09:00:00-04',
        '2099-10-05 09:00:00-04',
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
        square_receipt_url
    ) VALUES (
        test_slot_id,
        '2099-10-05 09:00:00-04',
        'standard',
        'standard',
        'Confirmation Test',
        'confirmation-test@example.com',
        2,
        1,
        'car',
        'confirmed',
        'paid',
        3000,
        NULL,
        'https://square.example/receipt'
    )
    RETURNING id INTO test_reservation_id;

    claim := public.claim_reservation_confirmation_email(
        test_reservation_id,
        first_claim_token
    );
    IF claim->>'status' <> 'claimed'
       OR claim->'reservation'->>'customer_email'
           <> 'confirmation-test@example.com'
       OR (claim->'reservation'->>'total_cents')::integer <> 3000 THEN
        RAISE EXCEPTION 'TEST_FAILED: confirmation email was not claimed';
    END IF;

    claim := public.claim_reservation_confirmation_email(
        test_reservation_id,
        second_claim_token
    );
    IF claim->>'status' <> 'processing' THEN
        RAISE EXCEPTION 'TEST_FAILED: concurrent email claim was not blocked';
    END IF;

    IF NOT public.release_reservation_confirmation_email(
        test_reservation_id,
        first_claim_token
    ) THEN
        RAISE EXCEPTION 'TEST_FAILED: email claim was not released';
    END IF;

    claim := public.claim_reservation_confirmation_email(
        test_reservation_id,
        second_claim_token
    );
    IF claim->>'status' <> 'claimed' THEN
        RAISE EXCEPTION 'TEST_FAILED: released email was not reclaimable';
    END IF;

    completed := public.complete_reservation_confirmation_email(
        test_reservation_id,
        second_claim_token,
        'resend-message-test'
    );
    IF NOT completed THEN
        RAISE EXCEPTION 'TEST_FAILED: email claim was not completed';
    END IF;

    claim := public.claim_reservation_confirmation_email(
        test_reservation_id,
        gen_random_uuid()
    );
    IF claim->>'status' <> 'sent'
       OR claim->>'message_id' <> 'resend-message-test' THEN
        RAISE EXCEPTION 'TEST_FAILED: completed email was not idempotent';
    END IF;

    RAISE NOTICE 'PASS: reservation confirmation email checks succeeded';
END;
$$;

ROLLBACK;
