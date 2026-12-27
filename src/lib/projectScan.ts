/**
 * Whole-project scans in parts. One scan checks up to 100 files / 200,000 characters,
 * the most security-relevant first. "Scan Pending" checks the next files at the same
 * commit, in the same order, and its report covers every part so far.
 */

/** Files one part of a whole-project scan checks at most. */
export const PROJECT_BATCH_FILES = 100;

export interface ProjectScanProgress {
  /** Parts done so far: 1 after the first scan. */
  batch: number;
  /** Code files in the project that the scan can read. */
  totalFiles: number;
  /** Code files checked so far, all parts together. */
  checkedFiles: number;
  /** Code files "Scan Pending" can still check. */
  pendingFiles: number;
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** The progress in a report's `projectScan`, or in the project card's status; null if absent or malformed. */
export function readProjectProgress(value: unknown): ProjectScanProgress | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Record<string, unknown>;
  if (!whole(p.batch) || p.batch < 1 || !whole(p.totalFiles) || !whole(p.checkedFiles) || !whole(p.pendingFiles)) return null;
  return { batch: p.batch, totalFiles: p.totalFiles, checkedFiles: p.checkedFiles, pendingFiles: p.pendingFiles };
}

/** Files the next part checks at most: "up to 100 more files". */
export function nextBatchSize(progress: ProjectScanProgress): number {
  return Math.min(PROJECT_BATCH_FILES, progress.pendingFiles);
}

/** Share of the project's files checked so far, 0-100, for the progress bar. */
export function checkedPercent(progress: ProjectScanProgress): number {
  if (progress.totalFiles <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((progress.checkedFiles / progress.totalFiles) * 100)));
}

/** The commit a report's whole-project scan read: "Scan Pending" continues at that commit. */
export function reportCommit(report: any): string | null {
  const sha = report?.repository?.commitSha ?? report?.pullRequest?.commitSha;
  return typeof sha === 'string' && sha ? sha : null;
}
