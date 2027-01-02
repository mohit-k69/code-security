/**
 * Request limits for the Vercel functions: protection against request floods (a script
 * sending thousands of requests at once to take the app down or run up its bills).
 *
 * Each rule is a "token bucket": a caller (a network, or an account) may send a short burst
 * of `capacity` requests, then `perMinute` requests a minute at a steady pace. A request over
 * the limit gets 429 with how long to wait (Retry-After), so requests are let in in order,
 * never all at once.
 *
 * Two layers:
 * 1. This server's own memory: free and instant, it stops a flood from one address before
 *    any database call. Each running server copy counts on its own.
 * 2. The shared bucket in the database (take_request_token): one count across every server
 *    copy. If the database can't answer in time, the request goes ahead (the memory layer
 *    still applies): a slow database must never lock real people out.
 *
 * Network addresses are never stored: buckets are keyed by a keyed hash of the address (an
 * IPv6 address by its /64 network, which one person or provider usually holds whole).
 */
import { createHmac } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getHeader, sendJson, type ApiRequest, type ApiResponse } from "./http.js";

export interface LimitRule {
  /** Bucket group, part of the database key. Letters, digits and dashes. */
  name: string;
  /** Most requests allowed in a burst. */
  capacity: number;
  /** Steady refill: requests allowed per minute once the burst is used. */
  perMinute: number;
}

/**
 * The limits. Sized for a person using the app in a browser (opening the app makes about
 * 15 quick calls; browsing repositories a few a minute), far below what a script sends.
 * Every bucket refills within a day (capacity / perMinute <= 1440), as the database expects.
 */
export const LIMITS = {
  /** Repository and connection calls (/api/functions/*), per network. */
  functionsPerNetwork: { name: "fn-net", capacity: 120, perMinute: 60 },
  /** The same calls, per signed-in account. */
  functionsPerAccount: { name: "fn-acct", capacity: 60, perMinute: 30 },
  /** Recovery phrase screens (create/confirm/status), per network. */
  recoveryPhrasePerNetwork: { name: "phrase-net", capacity: 20, perMinute: 6 },
  /** Account recovery (check a phrase, set a new password), per network. */
  recoveryPerNetwork: { name: "recovery-net", capacity: 10, perMinute: 2 },
  /** Starting and finishing a GitHub / GitLab / Bitbucket connection, per network. */
  oauthPerNetwork: { name: "oauth-net", capacity: 20, perMinute: 10 },
} satisfies Record<string, LimitRule>;

export interface LimitResult {
  allowed: boolean;
  /** When not allowed: milliseconds until the next request can go through. */
  retryAfterMs: number;
}

// ---------------------------------------------------------------------------
// Who is asking
// ---------------------------------------------------------------------------

/**
 * The caller's address. On Vercel these headers are set by Vercel itself (a value the
 * caller sends is replaced), so they can't be used to pose as someone else. Locally (the
 * Express dev server) the socket address is used.
 */
export function clientAddress(req: ApiRequest): string | null {
  const candidates = [
    getHeader(req, "x-vercel-forwarded-for"),
    getHeader(req, "x-real-ip"),
    getHeader(req, "x-forwarded-for"),
  ];
  for (const value of candidates) {
    const first = value?.split(",")[0]?.trim();
    if (first) return first;
  }
  return req.socket?.remoteAddress || null;
}

/** An IPv6 address's /64 network (its first four groups); an IPv4 address as it is. */
export function networkOf(address: string): string {
  const plain = address.replace(/^::ffff:/i, "").replace(/^\[|\]$/g, "").split("%")[0];
  if (!plain.includes(":")) return plain;
  const [head, tail = ""] = plain.toLowerCase().split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const missing = Math.max(0, 8 - headGroups.length - tailGroups.length);
  const groups = plain.includes("::")
    ? [...headGroups, ...Array(missing).fill("0"), ...tailGroups]
    : headGroups;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

function hashKey(): string {
  return (
    process.env.RATE_LIMIT_SALT ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    "cody-rate-limit"
  );
}

/** The key for the caller's network: a keyed hash, so the address itself is never stored. */
export function networkKey(req: ApiRequest): string {
  const address = clientAddress(req);
  if (!address) return "unknown";
  return createHmac("sha256", hashKey()).update(networkOf(address)).digest("hex").slice(0, 32);
}

// ---------------------------------------------------------------------------
// Layer 1: this server's memory
// ---------------------------------------------------------------------------

interface MemoryBucket {
  tokens: number;
  updatedAt: number;
}

// Bounded, so a flood from many addresses can't fill the server's memory: past the cap the
// least recently used bucket is dropped (a Map keeps insertion order; each use re-inserts).
const MEMORY_BUCKET_CAP = 20_000;
const memoryBuckets = new Map<string, MemoryBucket>();

export function takeMemoryToken(rule: LimitRule, key: string, now = Date.now()): LimitResult {
  const id = `${rule.name}:${key}`;
  const perMs = rule.perMinute / 60_000;
  const bucket = memoryBuckets.get(id);
  let tokens = bucket
    ? Math.min(rule.capacity, bucket.tokens + Math.max(0, now - bucket.updatedAt) * perMs)
    : rule.capacity;
  const allowed = tokens >= 1;
  if (allowed) tokens -= 1;
  memoryBuckets.delete(id);
  memoryBuckets.set(id, { tokens, updatedAt: now });
  if (memoryBuckets.size > MEMORY_BUCKET_CAP) {
    const oldest = memoryBuckets.keys().next().value;
    if (oldest !== undefined) memoryBuckets.delete(oldest);
  }
  return { allowed, retryAfterMs: allowed ? 0 : Math.ceil((1 - tokens) / perMs) };
}

// ---------------------------------------------------------------------------
// Layer 2: the shared bucket in the database
// ---------------------------------------------------------------------------

const SHARED_TIMEOUT_MS = 800;
// Until the database function exists (the migration is applied), don't ask for it on every
// request: skip the shared layer for a minute after it answers "no such function".
let sharedMissingUntil = 0;

export async function takeSharedToken(
  admin: SupabaseClient | null,
  rule: LimitRule,
  key: string,
): Promise<LimitResult> {
  const open: LimitResult = { allowed: true, retryAfterMs: 0 };
  if (!admin || Date.now() < sharedMissingUntil) return open;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = admin.rpc("take_request_token", {
      p_bucket: `${rule.name}:${key}`,
      p_capacity: rule.capacity,
      p_per_minute: rule.perMinute,
    });
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SHARED_TIMEOUT_MS);
    });
    const result = await Promise.race([call, timeout]);
    if (!result) return open;
    const { data, error } = result as { data: unknown; error: { code?: string; message?: string } | null };
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") sharedMissingUntil = Date.now() + 60_000;
      else console.warn(`[rateLimit] shared bucket unavailable: ${error.message ?? "unknown error"}`);
      return open;
    }
    const waitMs = typeof data === "number" ? data : Number(data);
    return Number.isFinite(waitMs) && waitMs > 0 ? { allowed: false, retryAfterMs: waitMs } : open;
  } catch {
    return open;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Answering
// ---------------------------------------------------------------------------

export function retryAfterSeconds(result: LimitResult): number {
  return Math.max(1, Math.ceil(result.retryAfterMs / 1000));
}

/** 429 with how long to wait, in the header and in words. */
export function sendTooManyRequests(res: ApiResponse, result: LimitResult): void {
  const seconds = retryAfterSeconds(result);
  res.setHeader("Retry-After", String(seconds));
  sendJson(res, 429, {
    error: `Too many requests right now. Please wait ${describeWait(seconds)} and try again.`,
    code: "RATE_LIMITED",
    retryAfterSeconds: seconds,
  });
}

export function describeWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** Both layers for one rule and key. */
export async function checkLimit(
  admin: SupabaseClient | null,
  rule: LimitRule,
  key: string,
): Promise<LimitResult> {
  const local = takeMemoryToken(rule, key);
  if (!local.allowed) return local;
  return takeSharedToken(admin, rule, key);
}

/**
 * Checks the caller's network against `rule` and answers 429 when over it. Returns true
 * when the request may go ahead.
 */
export async function allowNetwork(
  req: ApiRequest,
  res: ApiResponse,
  admin: SupabaseClient | null,
  rule: LimitRule,
): Promise<boolean> {
  const result = await checkLimit(admin, rule, networkKey(req));
  if (result.allowed) return true;
  sendTooManyRequests(res, result);
  return false;
}

/** For tests: forget every in-memory bucket and the "function missing" note. */
export function __resetRateLimitsForTests(): void {
  memoryBuckets.clear();
  sharedMissingUntil = 0;
}
