-- Migration: replace the lifetime 5-review cap with a rolling daily scan limit.
--
-- Every scan that uses the AI pipeline (PR, Paste Code, Upload) counts toward
-- one limit per user: DAILY_SCAN_LIMIT scans in any rolling 24 hours.
--
-- Usage is recorded in scan_usage, a ledger that users can read but never
-- change. A scan is charged when it is reserved, and refunded only if the
-- server releases it because the scan failed or found nothing to check.
-- Editing or deleting a review row therefore never gives a scan back, and
-- starting many scans at once cannot get past the limit.
--
-- Deploy this migration together with the analyze-repository and
-- analyze-snippet edge functions.

-- 1. The limit, defined in one place.
CREATE OR REPLACE FUNCTION public.daily_scan_limit()
RETURNS INT
LANGUAGE sql
IMMUTABLE
AS $$ SELECT 10 $$;

-- 2. Usage ledger. review_id has no foreign key on purpose: removing a review
--    from history must not remove its usage.
CREATE TABLE IF NOT EXISTS public.scan_usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    review_id UUID,
    review_type TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One usage row per reservation, so release can refund exactly that scan.
CREATE UNIQUE INDEX IF NOT EXISTS idx_scan_usage_review_id
    ON public.scan_usage (review_id) WHERE review_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_scan_usage_user_created
    ON public.scan_usage (user_id, created_at DESC);

ALTER TABLE public.scan_usage ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own scan usage" ON public.scan_usage;
CREATE POLICY "Users can read own scan usage"
    ON public.scan_usage
    FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);
-- No INSERT, UPDATE or DELETE policies: only the functions below write here.

-- 3. Quota for a user: scans charged in the last 24 hours (running scans included).
--    resets_at is when the oldest counted scan leaves the window, which is when
--    the next scan becomes available once the limit is reached.
CREATE OR REPLACE FUNCTION public.scan_quota_for(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_limit INT := public.daily_scan_limit();
    v_used INT;
    v_oldest TIMESTAMPTZ;
BEGIN
    SELECT count(*), min(created_at) INTO v_used, v_oldest
    FROM public.scan_usage
    WHERE user_id = p_user_id AND created_at > now() - interval '24 hours';

    RETURN jsonb_build_object(
        'limit', v_limit,
        'used', v_used,
        'remaining', GREATEST(v_limit - v_used, 0),
        'resets_at', CASE WHEN v_oldest IS NULL THEN NULL ELSE v_oldest + interval '24 hours' END
    );
END;
$$;

-- 4. Quota for the signed-in user, for the "scans left today" counter.
CREATE OR REPLACE FUNCTION public.get_scan_quota()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;
    RETURN public.scan_quota_for(auth.uid());
END;
$$;

-- 5. Reserve a scan. p_limit is kept so callers written for the old signature
--    keep working, but it is ignored: the limit comes from daily_scan_limit().
DROP FUNCTION IF EXISTS public.reserve_review_slot(UUID, INT, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT);

CREATE OR REPLACE FUNCTION public.reserve_review_slot(
    p_user_id UUID,
    p_name TEXT,
    p_review_type TEXT,
    p_repository_owner TEXT DEFAULT NULL,
    p_repository_name TEXT DEFAULT NULL,
    p_pr_number INTEGER DEFAULT NULL,
    p_commit_sha TEXT DEFAULT NULL,
    p_limit INT DEFAULT NULL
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
        user_id, name, review_type, repository_owner, repository_name, pr_number, commit_sha, verdict, last_heartbeat_at
    ) VALUES (
        p_user_id, p_name, p_review_type, p_repository_owner, p_repository_name, p_pr_number, p_commit_sha, 'IN_PROGRESS', now()
    ) RETURNING id INTO v_reservation_id;

    -- Charge the scan now. Only release_review_reservation can refund it.
    INSERT INTO public.scan_usage (user_id, review_id, review_type)
    VALUES (p_user_id, v_reservation_id, p_review_type);

    RETURN v_reservation_id;
END;
$$;

-- 6. Finalize a scan: store the report and (for PRs) mark the commit as
--    reviewed for the PR selector. Usage was already charged at reservation,
--    so a failure here never makes a scan free.
CREATE OR REPLACE FUNCTION public.finalize_review(
    p_reservation_id UUID,
    p_user_id UUID,
    p_verdict TEXT,
    p_total_findings INT,
    p_report JSONB
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_review public.reviews%ROWTYPE;
BEGIN
    UPDATE public.reviews
    SET verdict = p_verdict,
        total_findings = p_total_findings,
        report = p_report
    WHERE id = p_reservation_id AND user_id = p_user_id
    RETURNING * INTO v_review;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Reservation not found or unauthorized';
    END IF;

    IF v_review.pr_number IS NOT NULL AND v_review.repository_owner IS NOT NULL AND v_review.repository_name IS NOT NULL
       AND v_review.commit_sha IS NOT NULL THEN
        INSERT INTO public.pr_reviews (
            user_id, provider, repository_owner, repository_name, pr_number, commit_sha
        ) VALUES (
            p_user_id, v_review.review_type, v_review.repository_owner, v_review.repository_name, v_review.pr_number, v_review.commit_sha
        );
    END IF;
END;
$$;

-- 6b. Release a scan that failed or found nothing to check: remove the
--     reservation and refund its usage.
CREATE OR REPLACE FUNCTION public.release_review_reservation(
    p_reservation_id UUID,
    p_user_id UUID
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    DELETE FROM public.reviews
    WHERE id = p_reservation_id AND user_id = p_user_id AND verdict = 'IN_PROGRESS';

    DELETE FROM public.scan_usage
    WHERE review_id = p_reservation_id AND user_id = p_user_id;
END;
$$;

-- 6c. Users must not be able to change or delete a running scan's row. Before this
--     migration they could update or delete any of their reviews; running
--     scans are now owned by the server until they finish.
DROP POLICY IF EXISTS "Users can update own reviews" ON public.reviews;
CREATE POLICY "Users can update own reviews"
    ON public.reviews
    FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id AND verdict <> 'IN_PROGRESS')
    WITH CHECK (auth.uid() = user_id AND verdict <> 'IN_PROGRESS');

DROP POLICY IF EXISTS "Users can delete own reviews" ON public.reviews;
CREATE POLICY "Users can delete own reviews"
    ON public.reviews
    FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id AND verdict <> 'IN_PROGRESS');

DROP POLICY IF EXISTS "Users can insert own reviews" ON public.reviews;
CREATE POLICY "Users can insert own reviews"
    ON public.reviews
    FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id AND verdict <> 'IN_PROGRESS');

-- 7. Only the edge functions (service role) may reserve, finalize, release or
--    heartbeat scans, or read another user's quota. Signed-in users may read
--    their own quota.
REVOKE EXECUTE ON FUNCTION public.scan_quota_for(UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.reserve_review_slot(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.finalize_review(UUID, UUID, TEXT, INT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.release_review_reservation(UUID, UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.heartbeat_review_reservation(UUID, UUID) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.scan_quota_for(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_review_slot(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_review(UUID, UUID, TEXT, INT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_review_reservation(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.heartbeat_review_reservation(UUID, UUID) TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_scan_quota() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_scan_quota() TO authenticated;
