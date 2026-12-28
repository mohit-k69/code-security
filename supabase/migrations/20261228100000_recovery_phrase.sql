-- Migration: one 5-word recovery phrase per account replaces the 10 one-time recovery codes.
--
-- * Each account has at most one phrase (user_id is the primary key).
-- * Only a slow, salted hash of the phrase is stored (scrypt, made by the API), never the words.
-- * The phrase is shown once, right after sign-up. Until the person presses Done (confirmed_at),
--   the app may replace it with a fresh one: nobody has kept that phrase yet (for example the tab
--   was closed before Done). Once confirmed it is permanent: no update can change it.
-- * Recovery (email + phrase) does not use the phrase up; it issues the same short-lived recovery
--   ticket as before (public.user_recovery_tickets), so the password-reset step is unchanged.

CREATE TABLE IF NOT EXISTS public.user_recovery_phrases (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    phrase_id UUID NOT NULL DEFAULT gen_random_uuid(),
    phrase_hash TEXT NOT NULL CHECK (phrase_hash LIKE 'scrypt$%'),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    confirmed_at TIMESTAMPTZ NULL
);

-- Clients can never read or write phrases: only the server (service_role) can.
ALTER TABLE public.user_recovery_phrases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_recovery_phrases FROM PUBLIC;
REVOKE ALL ON TABLE public.user_recovery_phrases FROM anon;
REVOKE ALL ON TABLE public.user_recovery_phrases FROM authenticated;
GRANT ALL ON TABLE public.user_recovery_phrases TO service_role;
GRANT ALL ON TABLE public.user_recovery_phrases TO postgres;

-- A confirmed phrase is permanent. Deleting the account still removes it (ON DELETE CASCADE).
CREATE OR REPLACE FUNCTION public.keep_recovery_phrase_fixed()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF OLD.confirmed_at IS NOT NULL THEN
        RAISE EXCEPTION 'RECOVERY_PHRASE_IS_PERMANENT';
    END IF;
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
        RAISE EXCEPTION 'RECOVERY_PHRASE_OWNER_IS_FIXED';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS user_recovery_phrases_fixed ON public.user_recovery_phrases;
CREATE TRIGGER user_recovery_phrases_fixed
    BEFORE UPDATE ON public.user_recovery_phrases
    FOR EACH ROW
    EXECUTE FUNCTION public.keep_recovery_phrase_fixed();

-- Stores a new phrase hash for an account.
--   'created'  : the account had no phrase.
--   'replaced' : the account had a phrase nobody confirmed; the new one takes its place.
--   'exists'   : the account already has a confirmed phrase; nothing changes.
CREATE OR REPLACE FUNCTION public.set_recovery_phrase(
    p_user_id UUID,
    p_phrase_hash TEXT
)
RETURNS TABLE (
    outcome TEXT,
    phrase_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_new_id UUID := pg_catalog.gen_random_uuid();
    v_confirmed_at TIMESTAMPTZ;
    v_found BOOLEAN;
BEGIN
    IF p_user_id IS NULL OR p_phrase_hash IS NULL OR p_phrase_hash NOT LIKE 'scrypt$%' THEN
        RAISE EXCEPTION 'INVALID_RECOVERY_PHRASE_INPUT';
    END IF;

    SELECT p.confirmed_at INTO v_confirmed_at
    FROM public.user_recovery_phrases AS p
    WHERE p.user_id = p_user_id
    FOR UPDATE;
    v_found := FOUND;

    IF NOT v_found THEN
        INSERT INTO public.user_recovery_phrases (user_id, phrase_id, phrase_hash)
        VALUES (p_user_id, v_new_id, p_phrase_hash)
        ON CONFLICT (user_id) DO NOTHING;

        IF FOUND THEN
            RETURN QUERY SELECT 'created'::TEXT, v_new_id;
            RETURN;
        END IF;

        -- Another request created the row first: continue as if it had been there.
        SELECT p.confirmed_at INTO v_confirmed_at
        FROM public.user_recovery_phrases AS p
        WHERE p.user_id = p_user_id
        FOR UPDATE;
    END IF;

    IF v_confirmed_at IS NOT NULL THEN
        RETURN QUERY SELECT 'exists'::TEXT, NULL::UUID;
        RETURN;
    END IF;

    UPDATE public.user_recovery_phrases AS p
    SET phrase_id = v_new_id,
        phrase_hash = p_phrase_hash,
        created_at = pg_catalog.now()
    WHERE p.user_id = p_user_id;

    RETURN QUERY SELECT 'replaced'::TEXT, v_new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.set_recovery_phrase(UUID, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.set_recovery_phrase(UUID, TEXT) FROM anon;
REVOKE ALL ON FUNCTION public.set_recovery_phrase(UUID, TEXT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.set_recovery_phrase(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_recovery_phrase(UUID, TEXT) TO postgres;

-- Marks the phrase the person saw as saved (the Done button). From then on it is permanent.
--   'confirmed' : this phrase is now (or was already) the account's permanent phrase.
--   'replaced'  : a newer phrase took its place (for example in another tab); nothing changes.
--   'missing'   : the account has no phrase.
CREATE OR REPLACE FUNCTION public.confirm_recovery_phrase(
    p_user_id UUID,
    p_phrase_id UUID
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_phrase_id UUID;
    v_confirmed_at TIMESTAMPTZ;
BEGIN
    SELECT p.phrase_id, p.confirmed_at INTO v_phrase_id, v_confirmed_at
    FROM public.user_recovery_phrases AS p
    WHERE p.user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'missing';
    END IF;

    IF v_phrase_id IS DISTINCT FROM p_phrase_id THEN
        RETURN 'replaced';
    END IF;

    IF v_confirmed_at IS NULL THEN
        UPDATE public.user_recovery_phrases AS p
        SET confirmed_at = pg_catalog.now()
        WHERE p.user_id = p_user_id;
    END IF;

    RETURN 'confirmed';
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_recovery_phrase(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.confirm_recovery_phrase(UUID, UUID) FROM anon;
REVOKE ALL ON FUNCTION public.confirm_recovery_phrase(UUID, UUID) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_recovery_phrase(UUID, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_recovery_phrase(UUID, UUID) TO postgres;

-- The 10 one-time recovery codes are gone: drop their functions and table (it only held hashes).
DROP FUNCTION IF EXISTS public.replace_user_recovery_codes_atomic(UUID, TEXT[]);
DROP FUNCTION IF EXISTS public.consume_recovery_code(UUID, TEXT);
DROP TABLE IF EXISTS public.user_recovery_codes;
