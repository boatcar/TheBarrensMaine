BEGIN;

ALTER TABLE public.reservations
    ADD COLUMN IF NOT EXISTS square_payment_id text,
    ADD COLUMN IF NOT EXISTS square_receipt_url text;

CREATE UNIQUE INDEX IF NOT EXISTS reservations_square_payment_id_unique
    ON public.reservations (square_payment_id)
    WHERE square_payment_id IS NOT NULL;

COMMIT;