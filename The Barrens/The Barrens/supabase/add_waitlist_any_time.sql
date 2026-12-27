-- "Any time on this day" waitlist entries store wave_time = NULL. The queue
-- worker already matches NULL against every wave on the target date.

ALTER TABLE public.waitlist ALTER COLUMN wave_time DROP NOT NULL;

-- UNIQUE (email, pass_type, target_date, wave_time) treats NULLs as distinct,
-- so add a partial index to keep one any-time entry per guest and date.
CREATE UNIQUE INDEX IF NOT EXISTS waitlist_any_time_signup
ON public.waitlist (email, pass_type, target_date)
WHERE wave_time IS NULL;
