-- PR list status (Needs review / Scanned).
--
-- A scan of a pull request that has nothing to check (for example only images or
-- docs changed) is not saved to history and does not use a scan. Record it in
-- pr_reviews with no_code = true, so the PR is listed under "Scanned" and the
-- automatic picker does not choose it again until it gets new commits.
ALTER TABLE public.pr_reviews
    ADD COLUMN IF NOT EXISTS no_code BOOLEAN NOT NULL DEFAULT false;

-- Each user's PR list reads their own scans of one repository.
CREATE INDEX IF NOT EXISTS idx_pr_reviews_user_repo_pr
    ON public.pr_reviews (user_id, provider, repository_owner, repository_name, pr_number);

CREATE INDEX IF NOT EXISTS idx_reviews_user_repo_pr
    ON public.reviews (user_id, review_type, repository_owner, repository_name, pr_number);
