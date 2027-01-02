-- Migration: protection against request floods (fake sign-ups, login floods, scripted scans).
--
-- 1. Request buckets: a shared "token bucket" per route and per caller (network or account).
--    Each bucket holds up to `capacity` tokens and refills at a steady rate; every request
--    takes one. An empty bucket means "wait": the caller is told how long until the next
--    token, so requests are let in at a steady pace instead of all at once.
-- 2. The scan waiting line: at most scan_line_capacity() scans run at the same time across
--    all accounts. Anyone past that gets a numbered place in line and is let in, in order
--    of arrival, as running scans finish.
-- 3. Scans per network: one network (IP address) can start at most a burst of 30 scans and
--    then one every 5 minutes, across all of its accounts, so a pile of fake accounts on one
--    connection cannot burn through AI scans.
--
-- Everything here is callable by the service role only (the servers), never from a browser.

-- ---------------------------------------------------------------------------
-- 1. Request buckets
-- ---------------------------------------------------------------------------

-- UNLOGGED: rate-limit counters are short-lived, so they skip the write-ahead log (faster
-- writes under load). After a database crash the table comes back empty, which only means
-- every bucket starts full again.
CREATE UNLOGGED TABLE IF NOT EXISTS public.request_rate_buckets (
    bucket TEXT PRIMARY KEY,
    tokens DOUBLE PRECISION NOT NULL,
    last_allowed BOOLEAN NOT NULL DEFAULT true,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.request_rate_buckets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.request_rate_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.request_rate_buckets TO service_role;

CREATE INDEX IF NOT EXISTS request_rate_buckets_updated_at_idx
    ON public.request_rate_buckets (updated_at);

-- Takes one token from a bucket. Returns 0 when the request may go ahead, otherwise how many
-- milliseconds until the next token (the caller answers 429 with that wait).
-- p_capacity: the most requests allowed in a burst. p_per_minute: the steady refill rate.
-- Callers keep every bucket able to refill within a day (capacity / per_minute <= 1440),
-- so a bucket untouched for a day is full and its row can be dropped.
CREATE OR REPLACE FUNCTION public.take_request_token(
    p_bucket TEXT,
    p_capacity INT,
    p_per_minute DOUBLE PRECISION
) RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_now TIMESTAMPTZ := clock_timestamp();
    v_per_second DOUBLE PRECISION;
    v_tokens DOUBLE PRECISION;
    v_allowed BOOLEAN;
BEGIN
    IF p_bucket IS NULL OR length(p_bucket) = 0 OR length(p_bucket) > 200 THEN
        RAISE EXCEPTION 'take_request_token: invalid bucket name';
    END IF;
    IF p_capacity IS NULL OR p_capacity < 1 OR p_per_minute IS NULL OR p_per_minute <= 0 THEN
        RAISE EXCEPTION 'take_request_token: invalid limits';
    END IF;
    v_per_second := p_per_minute / 60.0;

    -- One statement: refill by the time since the last request (never above capacity),
    -- then take a token if at least one is there. The row lock of the upsert makes
    -- simultaneous requests for the same bucket wait for each other, so none is counted twice.
    INSERT INTO public.request_rate_buckets AS b (bucket, tokens, last_allowed, updated_at)
    VALUES (p_bucket, p_capacity - 1, true, v_now)
    ON CONFLICT (bucket) DO UPDATE SET
        tokens = CASE
            WHEN LEAST(p_capacity::DOUBLE PRECISION,
                       b.tokens + GREATEST(0, EXTRACT(EPOCH FROM (v_now - b.updated_at))) * v_per_second) >= 1
            THEN LEAST(p_capacity::DOUBLE PRECISION,
                       b.tokens + GREATEST(0, EXTRACT(EPOCH FROM (v_now - b.updated_at))) * v_per_second) - 1
            ELSE LEAST(p_capacity::DOUBLE PRECISION,
                       b.tokens + GREATEST(0, EXTRACT(EPOCH FROM (v_now - b.updated_at))) * v_per_second)
        END,
        last_allowed = LEAST(p_capacity::DOUBLE PRECISION,
                             b.tokens + GREATEST(0, EXTRACT(EPOCH FROM (v_now - b.updated_at))) * v_per_second) >= 1,
        updated_at = v_now
    RETURNING tokens, last_allowed INTO v_tokens, v_allowed;

    -- Now and then, drop buckets nobody has used for a day (they would be full anyway).
    IF random() < 0.002 THEN
        DELETE FROM public.request_rate_buckets WHERE updated_at < v_now - interval '1 day';
    END IF;

    IF v_allowed THEN
        RETURN 0;
    END IF;
    RETURN GREATEST(1, CEIL((1 - v_tokens) / v_per_second * 1000))::INT;
END;
$$;

REVOKE ALL ON FUNCTION public.take_request_token(TEXT, INT, DOUBLE PRECISION) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.take_request_token(TEXT, INT, DOUBLE PRECISION) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The scan waiting line
-- ---------------------------------------------------------------------------

-- How many scans may run at the same time across all accounts. Change this one number to
-- let more (or fewer) scans run at once.
CREATE OR REPLACE FUNCTION public.scan_line_capacity() RETURNS INT
LANGUAGE sql
IMMUTABLE
AS $$ SELECT 20 $$;

-- One place in line per account. The ticket number is the order of arrival. A place is
-- kept while the person's screen keeps asking (every few seconds); a place not asked about
-- for 90 seconds (tab closed) is given up, so a closed tab never holds the line.
CREATE TABLE IF NOT EXISTS public.scan_line (
    ticket BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.scan_line ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.scan_line FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.scan_line TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.scan_line_ticket_seq TO service_role;

-- Counting the scans running right now reads only in-progress rows.
CREATE INDEX IF NOT EXISTS reviews_in_progress_heartbeat_idx
    ON public.reviews (last_heartbeat_at)
    WHERE verdict = 'IN_PROGRESS';

-- Reserves a scan like reserve_review_slot (same per-account checks and the same errors:
-- 'Idempotency conflict...' and 'Daily scan limit exceeded'), but only when there is room:
--   {"reservation_id": "<uuid>"}                        the scan may start now
--   {"queued": true, "position": 3, "running": 20, ...}  wait; ask again in a few seconds
--   {"limited": "network", "retry_after_ms": 41000}      too many scans from this network
-- p_network: a hash of the caller's IP address (never the address itself), or NULL.
CREATE OR REPLACE FUNCTION public.reserve_review_slot_in_line(
    p_user_id UUID,
    p_name TEXT,
    p_review_type TEXT,
    p_repository_owner TEXT DEFAULT NULL,
    p_repository_name TEXT DEFAULT NULL,
    p_pr_number INTEGER DEFAULT NULL,
    p_commit_sha TEXT DEFAULT NULL,
    p_pr_title TEXT DEFAULT NULL,
    p_pr_branch TEXT DEFAULT NULL,
    p_pr_url TEXT DEFAULT NULL,
    p_network TEXT DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_quota JSONB;
    v_reservation_id UUID;
    v_existing_reservation UUID;
    v_capacity INT := public.scan_line_capacity();
    v_running INT;
    v_ticket BIGINT;
    v_ahead INT;
    v_wait INT;
BEGIN
    -- Per-account lock first (as reserve_review_slot and use_ocr_slot take it), then the
    -- line's lock: always in this order, so two reservations can never wait on each other.
    PERFORM pg_advisory_xact_lock(hashtext(p_user_id::text));

    -- Scans that stopped without finishing (no heartbeat for 15 minutes) are refunded.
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

    -- Out of scans: say so now rather than after a wait in line.
    v_quota := public.scan_quota_for(p_user_id);
    IF (v_quota->>'remaining')::INT <= 0 THEN
        RAISE EXCEPTION 'Daily scan limit exceeded';
    END IF;

    -- The line. Held only for the few statements below, so reservations stay quick.
    PERFORM pg_advisory_xact_lock(hashtext('cody:scan_line'));

    DELETE FROM public.scan_line WHERE last_seen_at < now() - interval '90 seconds';

    -- Scans running now. A scan can't run past the Edge Function time limit (under 7
    -- minutes), so an older in-progress row is a stopped scan and takes no room.
    SELECT count(*) INTO v_running
    FROM public.reviews
    WHERE verdict = 'IN_PROGRESS'
      AND last_heartbeat_at > now() - interval '7 minutes';

    SELECT ticket INTO v_ticket FROM public.scan_line WHERE user_id = p_user_id;
    IF v_ticket IS NOT NULL THEN
        UPDATE public.scan_line SET last_seen_at = now() WHERE ticket = v_ticket;
        SELECT count(*) INTO v_ahead FROM public.scan_line WHERE ticket < v_ticket;
    ELSE
        SELECT count(*) INTO v_ahead FROM public.scan_line;
    END IF;

    -- Let in only while there is room for everyone ahead as well: first come, first served.
    IF v_ahead >= v_capacity - v_running THEN
        IF v_ticket IS NULL THEN
            INSERT INTO public.scan_line (user_id) VALUES (p_user_id) RETURNING ticket INTO v_ticket;
        END IF;
        RETURN jsonb_build_object(
            'queued', true,
            'position', v_ahead + 1,
            'running', v_running,
            'capacity', v_capacity
        );
    END IF;

    -- Scans per network, counted only when a scan is actually let in (waiting in line
    -- costs nothing). Rolled back with everything else if the reservation fails below.
    IF p_network IS NOT NULL AND length(p_network) BETWEEN 1 AND 100 THEN
        v_wait := public.take_request_token('scan-network:' || p_network, 30, 0.2);
        IF v_wait > 0 THEN
            DELETE FROM public.scan_line WHERE user_id = p_user_id;
            RETURN jsonb_build_object('limited', 'network', 'retry_after_ms', v_wait);
        END IF;
    END IF;

    DELETE FROM public.scan_line WHERE user_id = p_user_id;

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

    RETURN jsonb_build_object('reservation_id', v_reservation_id);
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_review_slot_in_line(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_review_slot_in_line(UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
