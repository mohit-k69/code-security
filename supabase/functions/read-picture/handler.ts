/**
 * The read-picture request, step by step: signed-in user, a valid picture, a free reading
 * under the daily limit, then the reading itself. No Deno globals, so tests can run it.
 */
import { checkPictureInput, type PictureModelCall, readCheckedPicture } from "./pictureReader.ts";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Room for the picture's base64 plus the rest of the JSON. */
const MAX_BODY_LENGTH = 4.5 * 1024 * 1024 + 64 * 1024;

export interface PictureRequestDeps {
  /** The signed-in user's id for this Authorization header, or null. */
  authenticate(authHeader: string): Promise<string | null>;
  /** Allows and records one reading (use_ocr_slot), or says why not. */
  useSlot(userId: string): Promise<{ data: unknown; error: { message: string } | null }>;
  /** Null when the AI key is not set. */
  callModel: PictureModelCall | null;
  /**
   * Request floods: whether this account may send another picture now (a short burst, then a
   * steady pace), and if not, how long until it may. Left out in tests that don't need it.
   */
  checkLimit?(userId: string): Promise<{ allowed: boolean; retryAfterMs: number }>;
}

function describeWait(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export async function handlePictureRequest(req: Request, deps: PictureRequestDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  try {
    // Reading a picture spends paid AI time, so it only serves signed-in users.
    const authHeader = req.headers.get("Authorization");
    const userId = authHeader ? await deps.authenticate(authHeader) : null;
    if (!userId) return json({ error: "Please sign in again." }, 401);

    const limit = deps.checkLimit ? await deps.checkLimit(userId) : { allowed: true, retryAfterMs: 0 };
    if (!limit.allowed) {
      const seconds = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      return json({
        isReadable: false,
        confidence: 0,
        error: `Too many pictures at once. Please wait ${describeWait(seconds)} and try again.`,
        code: "RATE_LIMITED",
        retryAfterSeconds: seconds,
      }, 429);
    }

    // A declared size over the limit is refused before the body is read.
    if (Number(req.headers.get("Content-Length") || 0) > MAX_BODY_LENGTH) {
      return json({ isReadable: false, confidence: 0, error: "Image is too large for OCR" }, 413);
    }
    const raw = await req.text();
    if (raw.length > MAX_BODY_LENGTH) return json({ isReadable: false, confidence: 0, error: "Image is too large for OCR" }, 413);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return json({ isReadable: false, confidence: 0, error: "The request was not valid JSON" }, 400);
    }
    const checked = checkPictureInput(body && typeof body === "object" ? body as Record<string, unknown> : null);
    if ("refused" in checked) return json(checked.refused.body, checked.refused.status);

    if (!deps.callModel) {
      console.warn("[read-picture] OPENROUTER_API_KEY not configured");
      return json({ isReadable: false, confidence: 0, error: "Picture reading is not configured" }, 503);
    }

    // Each reading counts toward the daily limit, and only while the user has scans left.
    const { data, error: slotError } = await deps.useSlot(userId);
    if (slotError) {
      console.error(`[read-picture] Limit check failed: ${slotError.message}`);
      return json({ error: "Couldn't check your daily limit. Please try again." }, 503);
    }
    const slot = (data && typeof data === "object" ? data : {}) as { allowed?: boolean; reason?: string; resets_at?: string };
    if (!slot.allowed) {
      const error = slot.reason === "ocr_limit"
        ? "You've read the most screenshots allowed today. Try again later, or paste the code instead."
        : "You've used all your scans for today. Try again when one frees up.";
      return json({ error, reason: slot.reason ?? "scan_limit", resetsAt: slot.resets_at ?? null }, 429);
    }

    const result = await readCheckedPicture(checked.picture, deps.callModel);
    return json(result.body as Record<string, unknown>, result.status);
  } catch (err) {
    console.error(`[read-picture] Unexpected failure: ${err instanceof Error ? err.message : String(err)}`);
    return json({ isReadable: false, confidence: 0, error: "Reading pictures isn't available right now." }, 500);
  }
}
