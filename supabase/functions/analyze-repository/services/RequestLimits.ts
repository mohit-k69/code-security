// ─── Request limits ─────────────────────────────────────────────
// Protection against request floods on the scan and picture functions, the
// same "token bucket" as the Vercel functions (api/_lib/rateLimit.ts): a
// short burst, then a steady pace; past it, 429 with how long to wait.
//
// Every call here is signed in, so the firm limit is per ACCOUNT: an account
// can't be faked, and making accounts is itself limited (Supabase Auth's own
// per-network limits and the bot check on sign-up). The network is also
// passed on, hashed, for the per-network scan cap in the database; inside an
// Edge Function the network address comes from forwarded headers, so that cap
// is a best-effort extra, not the main line.
//
// Two layers: this function copy's memory (free, instant), then the shared
// count in the database (take_request_token). If the database can't answer in
// time, the request goes ahead: a slow database must never lock people out.

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";

export interface LimitRule {
  name: string;
  capacity: number;
  perMinute: number;
}

export const EDGE_LIMITS = {
  /**
   * Calls to the scan functions per account: pull request lists, scans, and asking
   * about a place in the waiting line (every few seconds while waiting).
   */
  scanCallsPerAccount: { name: "scan-acct", capacity: 40, perMinute: 20 },
  /** Pictures read per account (the daily picture limit applies as well). */
  pictureReadsPerAccount: { name: "picture-acct", capacity: 10, perMinute: 6 },
} satisfies Record<string, LimitRule>;

export interface LimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

// ---------------------------------------------------------------------------
// Layer 1: this function copy's memory
// ---------------------------------------------------------------------------

const MEMORY_BUCKET_CAP = 20_000;
const memoryBuckets = new Map<string, { tokens: number; updatedAt: number }>();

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
// Layer 2: the shared count in the database
// ---------------------------------------------------------------------------

const SHARED_TIMEOUT_MS = 800;
let sharedMissingUntil = 0;

export async function takeSharedToken(
  admin: SupabaseClient | null,
  rule: LimitRule,
  key: string,
): Promise<LimitResult> {
  const open: LimitResult = { allowed: true, retryAfterMs: 0 };
  if (!admin || Date.now() < sharedMissingUntil) return open;
  let timer: number | undefined;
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
      // No such function yet (migration not applied): stop asking for a minute.
      if (error.code === "PGRST202" || error.code === "42883") sharedMissingUntil = Date.now() + 60_000;
      else console.warn(`[RequestLimits] shared count unavailable: ${error.message ?? "unknown error"}`);
      return open;
    }
    const waitMs = typeof data === "number" ? data : Number(data);
    return Number.isFinite(waitMs) && waitMs > 0 ? { allowed: false, retryAfterMs: waitMs } : open;
  } catch {
    return open;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Both layers, per account. */
export async function checkAccountLimit(
  admin: SupabaseClient | null,
  rule: LimitRule,
  userId: string,
): Promise<LimitResult> {
  const local = takeMemoryToken(rule, userId);
  if (!local.allowed) return local;
  return takeSharedToken(admin, rule, userId);
}

// ---------------------------------------------------------------------------
// Who is asking, and answering
// ---------------------------------------------------------------------------

/** The caller's network as the platform forwards it (best effort, see the top). */
export function clientAddress(req: Request): string | null {
  for (const name of ["cf-connecting-ip", "x-real-ip", "x-forwarded-for"]) {
    const first = req.headers.get(name)?.split(",")[0]?.trim();
    if (first) return first;
  }
  return null;
}

/** An IPv6 address's /64 network (one person or provider usually holds it whole). */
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

/** A keyed hash of the caller's network, so the address itself is never stored. */
export async function networkKey(req: Request): Promise<string | null> {
  const address = clientAddress(req);
  if (!address) return null;
  const secret = Deno.env.get("RATE_LIMIT_SALT") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "cody-rate-limit";
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(networkOf(address)));
  return Array.from(new Uint8Array(signature).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function describeWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** The body of a 429 answer, with how long to wait in seconds and in words. */
export function tooManyRequestsBody(result: LimitResult): Record<string, unknown> {
  const seconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
  return {
    error: `Too many requests right now. Please wait ${describeWait(seconds)} and try again.`,
    code: "RATE_LIMITED",
    retryAfterSeconds: seconds,
  };
}

/** For tests. */
export function __resetRequestLimitsForTests(): void {
  memoryBuckets.clear();
  sharedMissingUntil = 0;
}
