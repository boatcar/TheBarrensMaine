-- Run after add_square_webhook_reconciliation.sql.
-- All test rows and state changes are rolled back.

BEGIN;

INSERT INTO public.reservation_slots (
    starts_at,
    wave_starts_at,
    experience,
    is_open
)
VALUES (
    '2099-09-01 09:00:00-04',
    '2099-09-01 09:00:00-04',
    'standard',
    true
);

DO $$
DECLARE
    test_slot_id uuid;
    test_reservation public.reservations;
    reconciled boolean;
    claim_status text;
    first_claim_token uuid := '00000000-0000-4000-8000-000000000001';
    second_claim_token uuid := '00000000-0000-4000-8000-000000000002';
    third_claim_token uuid := '00000000-0000-4000-8000-000000000003';
BEGIN
    SELECT public.claim_square_webhook_event(
        'sandbox-event-test',
        'payment.updated',
        'sandbox-payment-test',
        first_claim_token
    ) INTO claim_status;

    IF claim_status <> 'claimed' THEN
        RAISE EXCEPTION 'TEST_FAILED: new webhook event was not claimed';
    END IF;

    SELECT public.claim_square_webhook_event(
        'sandbox-event-test',
        'payment.updated',
        'sandbox-payment-test',
        second_claim_token
    ) INTO claim_status;

    IF claim_status <> 'processing' THEN
        RAISE EXCEPTION 'TEST_FAILED: active webhook event was claimed twice';
    END IF;

    UPDATE public.square_webhook_events
    SET received_at = now() - interval '6 minutes'
    WHERE event_id = 'sandbox-event-test';

    SELECT public.claim_square_webhook_event(
        'sandbox-event-test',
        'payment.updated',
        'sandbox-payment-test',
        second_claim_token
    ) INTO claim_status;

    IF claim_status <> 'claimed' THEN
        RAISE EXCEPTION 'TEST_FAILED: stale webhook claim was not recovered';
    END IF;

    SELECT public.complete_square_webhook_event(
        'sandbox-event-test',
        first_claim_token
    ) INTO reconciled;

    IF reconciled THEN
        RAISE EXCEPTION 'TEST_FAILED: expired worker completed a newer claim';
    END IF;

    SELECT public.complete_square_webhook_event(
        'sandbox-event-test',
        second_claim_token
    ) INTO reconciled;

    IF NOT reconciled THEN
        RAISE EXCEPTION 'TEST_FAILED: current worker could not complete its claim';
    END IF;

    SELECT public.claim_square_webhook_event(
        'sandbox-event-test',
        'payment.updated',
        'sandbox-payment-test',
        third_claim_token
    ) INTO claim_status;

    IF claim_status <> 'completed' THEN
        RAISE EXCEPTION 'TEST_FAILED: completed webhook was not deduplicated';
    END IF;

    SELECT id INTO test_slot_id
    FROM public.reservation_slots
    WHERE starts_at = '2099-09-01 09:00:00-04'
      AND experience = 'standard';

    SELECT * INTO test_reservation
    FROM public.create_reservation_hold(
        test_slot_id,
        'Webhook Test Guest',
        'webhook-test@example.com',
        1,
        0,
        'car'
    );

    SELECT public.reconcile_square_payment(
        test_reservation.id,
        'sandbox-payment-test',
        'COMPLETED',
        'https://square.example/receipt',
        '2099-09-01 13:01:00+00'
    ) INTO reconciled;

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF NOT reconciled
       OR test_reservation.status <> 'confirmed'
       OR test_reservation.payment_status <> 'paid'
       OR test_reservation.hold_expires_at IS NOT NULL
       OR test_reservation.square_payment_id <> 'sandbox-payment-test' THEN
        RAISE EXCEPTION 'TEST_FAILED: completed payment was not reconciled';
    END IF;

    -- An older failure must not overwrite a newer completed payment.
    PERFORM public.reconcile_square_payment(
        test_reservation.id,
        'sandbox-payment-test',
        'FAILED',
        NULL,
        '2099-09-01 13:00:00+00'
    );

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF test_reservation.status <> 'confirmed'
       OR test_reservation.payment_status <> 'paid' THEN
        RAISE EXCEPTION 'TEST_FAILED: stale payment event overwrote confirmation';
    END IF;

    SELECT public.reconcile_square_refund(
        'sandbox-payment-test',
        'sandbox-refund-test',
        'PENDING',
        1500,
        '2099-09-01 13:02:00+00'
    ) INTO reconciled;

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF NOT reconciled
       OR test_reservation.status <> 'confirmed'
       OR test_reservation.payment_status <> 'refund_pending' THEN
        RAISE EXCEPTION 'TEST_FAILED: pending refund was not reconciled';
    END IF;

    -- A failed refund keeps the paid reservation and its inventory active.
    PERFORM public.reconcile_square_refund(
        'sandbox-payment-test',
        'sandbox-refund-test',
        'FAILED',
        1500,
        '2099-09-01 13:03:00+00'
    );

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF test_reservation.status <> 'confirmed'
       OR test_reservation.payment_status <> 'paid' THEN
        RAISE EXCEPTION 'TEST_FAILED: failed refund did not restore paid state';
    END IF;

    BEGIN
        PERFORM public.create_reservation_hold(
            test_slot_id,
            'Conflicting Guest',
            'refund-conflict@example.com',
            1,
            0,
            'car'
        );
        RAISE EXCEPTION 'TEST_FAILED: failed refund released active inventory'
            USING ERRCODE = 'P0002';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN
                RAISE;
            END IF;
    END;

    -- A partial refund leaves the reservation confirmed.
    PERFORM public.reconcile_square_refund(
        'sandbox-payment-test',
        'sandbox-refund-partial',
        'COMPLETED',
        500,
        '2099-09-01 13:04:00+00'
    );

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF test_reservation.status <> 'confirmed'
       OR test_reservation.payment_status <> 'partially_refunded' THEN
        RAISE EXCEPTION 'TEST_FAILED: partial refund state is incorrect';
    END IF;

    BEGIN
        PERFORM public.create_reservation_hold(
            test_slot_id,
            'Partial Refund Conflict',
            'partial-conflict@example.com',
            1,
            0,
            'car'
        );
        RAISE EXCEPTION 'TEST_FAILED: partial refund released active inventory'
            USING ERRCODE = 'P0002';
    EXCEPTION
        WHEN SQLSTATE 'P0001' THEN
            IF SQLERRM <> 'SLOT_UNAVAILABLE' THEN
                RAISE;
            END IF;
    END;

    -- A later failed refund must preserve the amount already refunded.
    PERFORM public.reconcile_square_refund(
        'sandbox-payment-test',
        'sandbox-refund-second',
        'FAILED',
        1000,
        '2099-09-01 13:05:00+00'
    );

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF test_reservation.status <> 'confirmed'
       OR test_reservation.payment_status <> 'partially_refunded' THEN
        RAISE EXCEPTION 'TEST_FAILED: failed refund erased partial refund state';
    END IF;

    -- A full refund cancels the reservation and releases its inventory.
    PERFORM public.reconcile_square_refund(
        'sandbox-payment-test',
        'sandbox-refund-full',
        'COMPLETED',
        1000,
        '2099-09-01 13:06:00+00'
    );

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF test_reservation.status <> 'cancelled'
       OR test_reservation.payment_status <> 'refunded' THEN
        RAISE EXCEPTION 'TEST_FAILED: full refund did not cancel reservation';
    END IF;

    -- A later duplicate payment event cannot undo refund state.
    PERFORM public.reconcile_square_payment(
        test_reservation.id,
        'sandbox-payment-test',
        'COMPLETED',
        'https://square.example/receipt',
        '2099-09-01 13:07:00+00'
    );

    SELECT * INTO test_reservation
    FROM public.reservations
    WHERE id = test_reservation.id;

    IF test_reservation.status <> 'cancelled'
       OR test_reservation.payment_status <> 'refunded' THEN
        RAISE EXCEPTION 'TEST_FAILED: payment event overwrote full refund';
    END IF;

    SELECT * INTO test_reservation
    FROM public.create_reservation_hold(
        test_slot_id,
        'Replacement Guest',
        'replacement@example.com',
        1,
        0,
        'car'
    );

    IF test_reservation.status <> 'held' THEN
        RAISE EXCEPTION 'TEST_FAILED: full refund did not release inventory';
    END IF;

    RAISE NOTICE 'PASS: Square payment and refund reconciliation checks succeeded';
END;
$$;

ROLLBACK;