/**
 * Test helpers for the recovery phrase (used by the recovery test suites).
 */
import { randomUUID } from 'crypto';
import { generateRecoveryPhrase, hashRecoveryPhrase } from '../../api/_lib/recoveryPhrase';

/**
 * Gives an account in a mock Supabase admin a saved (confirmed) recovery phrase, the way the
 * real `set_recovery_phrase` + `confirm_recovery_phrase` leave it, and returns the 5 words.
 * The mock must store rows for table `user_recovery_phrases`.
 */
export async function seedRecoveryPhrase(admin: any, userId: string): Promise<string> {
  const phrase = generateRecoveryPhrase();
  const now = new Date().toISOString();
  const { error } = await admin.from('user_recovery_phrases').insert({
    user_id: userId,
    phrase_id: randomUUID(),
    phrase_hash: await hashRecoveryPhrase(phrase),
    created_at: now,
    confirmed_at: now,
  });
  if (error) throw new Error('Could not seed the recovery phrase');
  return phrase;
}

/** A well-formed phrase (5 list words) that is not `phrase`. */
export function wrongPhrase(phrase: string): string {
  let other = generateRecoveryPhrase();
  while (other === phrase) other = generateRecoveryPhrase();
  return other;
}
