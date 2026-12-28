/**
 * Recovery phrase: 5 words, one per account, shown once after sign-up.
 *
 * With their email and this phrase a person can set a new password when they forget theirs
 * (POST /api/auth/recovery/verify, then /api/auth/recovery/reset-password).
 *
 * Only a slow, salted hash is stored (scrypt). The words themselves are never stored or logged:
 * they leave the server once, in the response that creates them.
 *
 * Until the person presses Done the phrase may be replaced by a fresh one (nobody has kept it yet);
 * once confirmed it is permanent. The database enforces both (migration 20261228100000).
 *
 * Server-only: the Vercel functions and the local Express server use this module.
 */
import { randomBytes, randomInt, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { RECOVERY_WORDS } from "./recoveryWords.js";

export const RECOVERY_PHRASE_WORDS = 5;

const WORD_SET: ReadonlySet<string> = new Set(RECOVERY_WORDS);

/** Longest input worth reading: 5 words of 8 letters plus generous spacing and numbering. */
const MAX_PHRASE_INPUT = 300;

// scrypt cost: ~80 ms and 32 MiB per hash, so a leaked hash cannot be guessed quickly.
const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const SCRYPT_MAXMEM = 128 * 1024 * 1024;

/** Picks 5 different words at random (about 55 bits). */
export function generateRecoveryPhrase(): string {
  const picked: string[] = [];
  while (picked.length < RECOVERY_PHRASE_WORDS) {
    const word = RECOVERY_WORDS[randomInt(RECOVERY_WORDS.length)];
    if (!picked.includes(word)) picked.push(word);
  }
  return picked.join(" ");
}

/**
 * Reads a typed or pasted phrase. Letter case, spaces, commas, dashes and numbering ("1. apple")
 * don't matter. Returns the 5 words joined by single spaces, or null unless the input is exactly
 * 5 words from the list.
 */
export function normalizeRecoveryPhrase(input: unknown): string | null {
  if (typeof input !== "string" || input.length > MAX_PHRASE_INPUT) return null;
  const words = input.toLowerCase().replace(/[^a-z]+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length !== RECOVERY_PHRASE_WORDS) return null;
  if (!words.every((word) => WORD_SET.has(word))) return null;
  return words.join(" ");
}

function runScrypt(secret: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(secret, salt, KEY_BYTES, { ...options, maxmem: SCRYPT_MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Hash to store: "scrypt$N$r$p$<salt>$<key>" (base64url). Throws for anything but a valid phrase. */
export async function hashRecoveryPhrase(phrase: string): Promise<string> {
  const normalized = normalizeRecoveryPhrase(phrase);
  if (!normalized) throw new Error("Not a recovery phrase");
  const salt = randomBytes(SALT_BYTES);
  const key = await runScrypt(normalized, salt, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return ["scrypt", SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("base64url"), key.toString("base64url")].join("$");
}

interface StoredHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}

/** Parses a stored hash; cost settings outside a sane range are refused (a bad row must not stall the server). */
function parseStoredHash(stored: string): StoredHash | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [N, r, p] = parts.slice(1, 4).map((value) => (/^\d{1,7}$/.test(value) ? Number(value) : NaN));
  const powerOfTwo = Number.isInteger(N) && N >= 1024 && N <= 131072 && (N & (N - 1)) === 0;
  if (!powerOfTwo || !(r >= 1 && r <= 16) || !(p >= 1 && p <= 4)) return null;
  const salt = Buffer.from(parts[4], "base64url");
  const key = Buffer.from(parts[5], "base64url");
  if (salt.length < SALT_BYTES || salt.length > 64 || key.length !== KEY_BYTES) return null;
  return { N, r, p, salt, key };
}

// Stand-in used when there is no stored hash, so an unknown email, an account without a phrase
// and a wrong phrase all take the same time to answer.
const NO_HASH: StoredHash = {
  N: SCRYPT_N,
  r: SCRYPT_R,
  p: SCRYPT_P,
  salt: Buffer.alloc(SALT_BYTES),
  key: Buffer.alloc(KEY_BYTES),
};

/** True only when `input` is the phrase behind `stored`. Always runs one scrypt. */
export async function verifyRecoveryPhrase(input: unknown, stored: string | null | undefined): Promise<boolean> {
  const normalized = normalizeRecoveryPhrase(input);
  const parsed = typeof stored === "string" ? parseStoredHash(stored) : null;
  const target = parsed ?? NO_HASH;
  const key = await runScrypt(normalized ?? "", target.salt, { N: target.N, r: target.r, p: target.p });
  return Boolean(parsed && normalized) && timingSafeEqual(key, target.key);
}

/** A failure the API should report with this status and error code. */
export class RecoveryPhraseError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RecoveryPhraseError";
  }
}

function isMissingDatabaseObject(error: { code?: string; message?: string }): boolean {
  const message = error.message || "";
  return (
    error.code === "42883" || // function does not exist
    error.code === "42P01" || // table does not exist
    error.code === "PGRST202" || // function not in the API schema cache
    error.code === "PGRST205" || // table not in the API schema cache
    message.includes("does not exist")
  );
}

function databaseFailure(error: { code?: string; message?: string }): RecoveryPhraseError {
  return isMissingDatabaseObject(error)
    ? new RecoveryPhraseError("RECOVERY_PHRASE_UNAVAILABLE", 503, "Recovery phrases are not available right now.")
    : new RecoveryPhraseError("RECOVERY_PHRASE_DATABASE_ERROR", 500, "Could not reach your recovery phrase. Please try again.");
}

export interface StoredRecoveryPhrase {
  phraseHash: string;
  confirmed: boolean;
}

/** The account's stored phrase hash, or null when it has none. */
export async function readRecoveryPhrase(admin: SupabaseClient, userId: string): Promise<StoredRecoveryPhrase | null> {
  const { data, error } = await admin
    .from("user_recovery_phrases")
    .select("phrase_hash, confirmed_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw databaseFailure(error);
  if (!data || typeof data.phrase_hash !== "string") return null;
  return { phraseHash: data.phrase_hash, confirmed: Boolean(data.confirmed_at) };
}

export type CreatedRecoveryPhrase =
  | { outcome: "created" | "replaced"; phrase: string; phraseId: string }
  | { outcome: "exists" };

/**
 * Makes a phrase for an account that has none (or only one nobody confirmed) and returns the
 * words, the only time they are ever available. An account with a confirmed phrase keeps it.
 */
export async function createRecoveryPhrase(admin: SupabaseClient, userId: string): Promise<CreatedRecoveryPhrase> {
  const phrase = generateRecoveryPhrase();
  const phraseHash = await hashRecoveryPhrase(phrase);
  const { data, error } = await admin.rpc("set_recovery_phrase", { p_user_id: userId, p_phrase_hash: phraseHash });
  if (error) throw databaseFailure(error);

  const row = (Array.isArray(data) ? data[0] : data) as { outcome?: unknown; phrase_id?: unknown } | null;
  if (row?.outcome === "exists") return { outcome: "exists" };
  if ((row?.outcome === "created" || row?.outcome === "replaced") && typeof row.phrase_id === "string") {
    return { outcome: row.outcome, phrase, phraseId: row.phrase_id };
  }
  throw new RecoveryPhraseError("RECOVERY_PHRASE_DATABASE_ERROR", 500, "Could not create your recovery phrase. Please try again.");
}

export type ConfirmOutcome = "confirmed" | "replaced" | "missing";

/** Marks the phrase the person saw (by its id) as saved. From then on it never changes. */
export async function confirmRecoveryPhrase(
  admin: SupabaseClient,
  userId: string,
  phraseId: string,
): Promise<ConfirmOutcome> {
  const { data, error } = await admin.rpc("confirm_recovery_phrase", { p_user_id: userId, p_phrase_id: phraseId });
  if (error) throw databaseFailure(error);
  if (data === "confirmed" || data === "replaced" || data === "missing") return data;
  throw new RecoveryPhraseError("RECOVERY_PHRASE_DATABASE_ERROR", 500, "Could not save your recovery phrase. Please try again.");
}
