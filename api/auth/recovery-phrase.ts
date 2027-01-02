/**
 * /api/auth/recovery-phrase: the signed-in person's recovery phrase.
 *
 *   GET                                  -> { success, saved }   (never the words)
 *   POST { action: "create" }            -> { success, phrase, phraseId, replaced }
 *                                           409 RECOVERY_PHRASE_ALREADY_SAVED once a phrase was confirmed
 *   POST { action: "confirm", phraseId } -> { success }           (the Done button; the phrase is then permanent)
 *                                           409 RECOVERY_PHRASE_REPLACED when a newer phrase took its place
 *
 * One function for all three keeps the Vercel function count low (Hobby plan limit).
 */
import { applyCors, handlePreflight, parseBody, sendJson, type ApiRequest, type ApiResponse } from "../_lib/http.js";
import { authenticateRequest, getSupabaseAdmin } from "../_lib/supabaseAdmin.js";
import { allowNetwork, LIMITS } from "../_lib/rateLimit.js";
import {
  RecoveryPhraseError,
  confirmRecoveryPhrase,
  createRecoveryPhrase,
  readRecoveryPhrase,
} from "../_lib/recoveryPhrase.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  applyCors(res, "GET, POST, OPTIONS");
  if (handlePreflight(req, res)) return;
  if (req.method !== "GET" && req.method !== "POST") {
    sendJson(res, 405, { error: "Method not allowed" });
    return;
  }

  if (!(await allowNetwork(req, res, getSupabaseAdmin(), LIMITS.recoveryPhrasePerNetwork))) return;
  const auth = await authenticateRequest(req, res, getSupabaseAdmin());
  if (!auth) return;
  const { admin, user } = auth;

  try {
    if (req.method === "GET") {
      const stored = await readRecoveryPhrase(admin, user.id);
      sendJson(res, 200, { success: true, saved: Boolean(stored?.confirmed) });
      return;
    }

    const body = parseBody(req);

    if (body.action === "create") {
      const created = await createRecoveryPhrase(admin, user.id);
      if (created.outcome === "exists") {
        sendJson(res, 409, {
          error: "RECOVERY_PHRASE_ALREADY_SAVED",
          message: "Your recovery phrase is already saved. For your safety it can't be shown again.",
        });
        return;
      }
      sendJson(res, 200, {
        success: true,
        phrase: created.phrase,
        phraseId: created.phraseId,
        replaced: created.outcome === "replaced",
      });
      return;
    }

    if (body.action === "confirm") {
      const phraseId = typeof body.phraseId === "string" ? body.phraseId : "";
      if (!UUID_PATTERN.test(phraseId)) {
        sendJson(res, 400, { error: "INVALID_REQUEST", message: "Missing recovery phrase id." });
        return;
      }
      const outcome = await confirmRecoveryPhrase(admin, user.id, phraseId);
      if (outcome === "confirmed") {
        sendJson(res, 200, { success: true });
      } else if (outcome === "replaced") {
        sendJson(res, 409, {
          error: "RECOVERY_PHRASE_REPLACED",
          message: "A newer recovery phrase was made in another window. Reload the page to see the one to save.",
        });
      } else {
        sendJson(res, 404, { error: "RECOVERY_PHRASE_MISSING", message: "There is no recovery phrase to save. Reload the page." });
      }
      return;
    }

    sendJson(res, 400, { error: "INVALID_REQUEST", message: "Unknown action." });
  } catch (err) {
    if (err instanceof RecoveryPhraseError) {
      sendJson(res, err.status, { error: err.code, message: err.message });
      return;
    }
    // Never log the request or response: the response may hold the phrase.
    console.error("[recovery-phrase] endpoint error:", err instanceof Error ? err.name : "unknown");
    sendJson(res, 500, { error: "RECOVERY_PHRASE_FAILED", message: "Something went wrong. Please try again." });
  }
}
