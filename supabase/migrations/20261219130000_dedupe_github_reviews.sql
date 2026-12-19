-- Migration: remove duplicate GitHub reviews from history.
--
-- Until now each finished GitHub scan was saved twice: once by the server
-- (finalize_review) and once more by the browser. Both copies hold the same
-- report, so they share report->>'scanId'. Keep the earliest copy (the
-- server's, created when the scan was reserved) and delete the others.
-- Usage is not affected: it lives in scan_usage.

DELETE FROM public.reviews AS dup
USING public.reviews AS keep
WHERE dup.user_id = keep.user_id
  AND dup.review_type = 'github'
  AND keep.review_type = 'github'
  AND dup.report ? 'scanId'
  AND dup.report->>'scanId' = keep.report->>'scanId'
  AND dup.verdict <> 'IN_PROGRESS'
  AND keep.verdict <> 'IN_PROGRESS'
  AND (keep.created_at, keep.id) < (dup.created_at, dup.id);
