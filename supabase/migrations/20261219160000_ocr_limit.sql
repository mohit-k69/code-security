-- Migration: put screenshot reading (OCR) under the daily limit.
--
-- Reading a screenshot calls a paid vision model before any scan is reserved,
-- so it needs its own guard. use_ocr_slot allows a read only when the user
-- still has scans left today (the scan that follows will be charged as usual)
-- and has read fewer than daily_ocr_limit() screenshots in the last 24 hours.
-- Each allowed read is recorded in ocr_usage, which users cannot change.
--
-- Deploy this migration before the code that calls use_ocr_slot (since 2026-12-28 the
-- read-picture Edge Function; before that the Vercel API).

-- 1. The OCR limit: 3 reads for every scan in the daily limit.
CREATE OR REPLACE FUNCTION public.daily_ocr_limit()
RETURNS INT
LANGUAGE sql
IMMUTABLE
AS $$ SELECT public.daily_scan_limit() * 3 $$;

-- 2. Usage ledger.
CREATE TABLE IF NOT EXISTS public.ocr_usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ocr_usage_user_created
    ON public.ocr_usage (user_id, created_at DESC);

ALTER TABLE public.ocr_usage ENABLE ROW LEVEL SECURITY;
-- No policies: only use_ocr_slot reads or writes this table.

-- 3. Allow and record one screenshot read, or refuse it.
--    Returns {"allowed": true} or {"allowed": false, "reason": "scan_limit" | "ocr_limit", "resets_at": ...}.
CREATE OR REPLACE FUNCTION public.use_ocr_slot(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_quota JSONB;
    v_used INT;
    v_oldest TIMESTAMPTZ;
BEGIN
    IF p_user_id IS NULL THEN
        RAISE EXCEPTION 'User required';
    END IF;

    -- Same per-user lock as reserve_review_slot, so parallel reads cannot overshoot.
    PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

    v_quota := public.scan_quota_for(p_user_id);
    IF (v_quota->>'remaining')::INT <= 0 THEN
        RETURN jsonb_build_object('allowed', false, 'reason', 'scan_limit', 'resets_at', v_quota->'resets_at');
    END IF;

    SELECT count(*), min(created_at) INTO v_used, v_oldest
    FROM public.ocr_usage
    WHERE user_id = p_user_id AND created_at > now() - interval '24 hours';

    IF v_used >= public.daily_ocr_limit() THEN
        RETURN jsonb_build_object('allowed', false, 'reason', 'ocr_limit', 'resets_at', v_oldest + interval '24 hours');
    END IF;

    INSERT INTO public.ocr_usage (user_id) VALUES (p_user_id);
    RETURN jsonb_build_object('allowed', true);
END;
$$;

REVOKE ALL ON FUNCTION public.use_ocr_slot(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.use_ocr_slot(UUID) TO service_role;
REVOKE ALL ON TABLE public.ocr_usage FROM anon, authenticated;
GRANT ALL ON TABLE public.ocr_usage TO service_role;
