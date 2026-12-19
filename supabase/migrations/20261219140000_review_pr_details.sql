-- Migration: store which pull request each scan was for (title, branch, link),
-- so history can show "#42 · Add login page · feature/login" for every scan.

ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS pr_title TEXT;
ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS pr_branch TEXT;
ALTER TABLE public.reviews ADD COLUMN IF NOT EXISTS pr_url TEXT;

-- reserve_review_slot gains three optional PR detail parameters. Everything
-- else is unchanged from 20261219120000_daily_scan_limit.sql.
DROP FUNCTION IF EXISTS public.reserve_review_slot(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INT);

CREATE OR REPLACE FUNCTION public.reserve_review_slot(
    p_user_id UUID,
    p_name TEXT,
    p_review_type TEXT,
    p_repository_owner TEXT DEFAULT NULL,
    p_repository_name TEXT DEFAULT NULL,
    p_pr_number INTEGER DEFAULT NULL,
    p_commit_sha TEXT DEFAULT NULL,
    p_limit INT DEFAULT NULL,
    p_pr_title TEXT DEFAULT NULL,
    p_pr_branch TEXT DEFAULT NULL,
    p_pr_url TEXT DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_quota JSONB;
    v_reservation_id UUID;
    v_existing_reservation UUID;
BEGIN
    -- Serialize reservations per user so parallel requests cannot overshoot the limit.
    PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

    -- Clean up stale reservations (no heartbeat in the last 15 minutes): the
    -- server stopped without finishing them, so their scans are refunded.
    WITH stale AS (
        DELETE FROM public.reviews
        WHERE user_id = p_user_id
          AND verdict = 'IN_PROGRESS'
          AND last_heartbeat_at < now() - interval '15 minutes'
        RETURNING id
    )
    DELETE FROM public.scan_usage WHERE review_id IN (SELECT id FROM stale);

    -- Idempotency: never scan the same PR commit twice.
    IF p_commit_sha IS NOT NULL AND p_pr_number IS NOT NULL THEN
        SELECT id INTO v_existing_reservation FROM public.reviews
        WHERE user_id = p_user_id
          AND review_type = p_review_type
          AND repository_owner = p_repository_owner
          AND repository_name = p_repository_name
          AND pr_number = p_pr_number
          AND commit_sha = p_commit_sha
        LIMIT 1;

        IF v_existing_reservation IS NOT NULL THEN
            RAISE EXCEPTION 'Idempotency conflict: review for this commit already exists or is in progress.';
        END IF;
    END IF;

    v_quota := public.scan_quota_for(p_user_id);
    IF (v_quota->>'remaining')::INT <= 0 THEN
        RAISE EXCEPTION 'Daily scan limit exceeded';
    END IF;

    INSERT INTO public.reviews (
        user_id, name, review_type, repository_owner, repository_name, pr_number, commit_sha,
        pr_title, pr_branch, pr_url, verdict, last_heartbeat_at
    ) VALUES (
        p_user_id, p_name, p_review_type, p_repository_owner, p_repository_name, p_pr_number, p_commit_sha,
        left(p_pr_title, 300), left(p_pr_branch, 255), left(p_pr_url, 2048), 'IN_PROGRESS', now()
    ) RETURNING id INTO v_reservation_id;

    -- Charge the scan now. Only release_review_reservation can refund it.
    INSERT INTO public.scan_usage (user_id, review_id, review_type)
    VALUES (p_user_id, v_reservation_id, p_review_type);

    RETURN v_reservation_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.reserve_review_slot(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_review_slot(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INT, TEXT, TEXT, TEXT) TO service_role;
