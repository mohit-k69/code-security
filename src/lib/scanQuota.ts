import { supabase } from './supabase';

/**
 * Daily scan limit, as reported by the server (public.get_scan_quota()).
 * The server is the only place the limit is enforced; the client uses this
 * to show "scans left today" and to disable scan buttons early.
 */
export interface ScanQuota {
  limit: number;
  used: number;
  remaining: number;
  /** When the oldest counted scan leaves the 24-hour window; null when none are counted. */
  resetsAt: Date | null;
}

export const DAILY_LIMIT_ERROR_CODE = 'DAILY_LIMIT_REACHED';

export function parseScanQuota(raw: any): ScanQuota | null {
  if (!raw || typeof raw !== 'object') return null;
  const limit = Number(raw.limit);
  const used = Number(raw.used);
  const remaining = Number(raw.remaining);
  if (![limit, used, remaining].every(Number.isFinite)) return null;
  const resetsRaw = raw.resets_at ?? raw.resetsAt ?? null;
  const resetsAt = resetsRaw ? new Date(resetsRaw) : null;
  return {
    limit,
    used,
    remaining,
    resetsAt: resetsAt && !Number.isNaN(resetsAt.getTime()) ? resetsAt : null,
  };
}

export async function fetchScanQuota(): Promise<ScanQuota | null> {
  try {
    const { data, error } = await supabase.rpc('get_scan_quota');
    if (error) {
      console.warn('[ScanQuota] Could not load scan quota:', error.message);
      return null;
    }
    return parseScanQuota(data);
  } catch (err) {
    console.warn('[ScanQuota] Could not load scan quota:', err);
    return null;
  }
}

/** "3h 20m", "45m", "under a minute": time until the next scan is available. */
export function formatTimeUntil(target: Date | null, now: Date = new Date()): string | null {
  if (!target) return null;
  // Never more than the 24-hour window, even if this device's clock is behind the server's.
  const ms = Math.min(target.getTime() - now.getTime(), 24 * 60 * 60_000);
  if (!Number.isFinite(ms)) return null;
  if (ms <= 60_000) return 'under a minute';
  const totalMinutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

export function dailyLimitMessage(quota: ScanQuota | null): string {
  const limit = quota?.limit ?? 10;
  const wait = formatTimeUntil(quota?.resetsAt ?? null);
  return wait
    ? `You've used all ${limit} scans for the last 24 hours. Your next scan is available in ${wait}.`
    : `You've used all ${limit} scans for the last 24 hours. Please try again later.`;
}

export interface FunctionErrorDetails {
  message: string;
  status?: number;
  code?: string;
  quota?: ScanQuota | null;
  /** For a "too many requests" answer: how long to wait before trying again. */
  retryAfterSeconds?: number;
}

/**
 * Reads the JSON body of a failed supabase.functions.invoke call, so the
 * server's own message (for example the daily limit message) reaches the user.
 */
export async function readFunctionError(error: any): Promise<FunctionErrorDetails> {
  const details: FunctionErrorDetails = { message: error?.message || 'Request failed.' };
  const context = error?.context;
  if (context && typeof context === 'object') {
    if (typeof context.status === 'number') details.status = context.status;
    try {
      const body = typeof context.clone === 'function' ? await context.clone().json() : await context.json();
      if (body?.error) details.message = body.error;
      if (body?.code) details.code = body.code;
      if (body?.quota) details.quota = parseScanQuota(body.quota);
      if (typeof body?.retryAfterSeconds === 'number') details.retryAfterSeconds = body.retryAfterSeconds;
    } catch {
      // Not a JSON body; keep the generic message.
    }
  }
  return details;
}

/** Server code for "too many requests right now": a short wait, not the daily limit. */
export const RATE_LIMITED_ERROR_CODE = 'RATE_LIMITED';

export function isRateLimitedError(details: FunctionErrorDetails): boolean {
  return details.code === RATE_LIMITED_ERROR_CODE;
}

export function isDailyLimitError(details: FunctionErrorDetails): boolean {
  if (isRateLimitedError(details)) return false;
  return details.code === DAILY_LIMIT_ERROR_CODE || details.status === 429;
}

/** Shown when a scan button is used while the client already knows the limit is reached. */
export const DAILY_LIMIT_REACHED_MESSAGE =
  "You've reached your daily scan limit. The scans-left counter on the home screen shows when your next scan is available.";
