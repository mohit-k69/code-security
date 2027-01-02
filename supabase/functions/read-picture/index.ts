/**
 * read-picture: reads code from an uploaded picture or a photo taken with the phone's camera,
 * with the same AI service and key as the scans. Pictures without code are turned away here,
 * before any scan. The browser sends { filename, mimeType, base64 } with the user's session.
 */
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.111.0";
import { handlePictureRequest } from "./handler.ts";
import { DEFAULT_PICTURE_MODEL, openRouterPictureCall } from "./pictureReader.ts";
import { checkAccountLimit, EDGE_LIMITS } from "../analyze-repository/services/RequestLimits.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "");

Deno.serve((req) => {
  const apiKey = Deno.env.get("OPENROUTER_API_KEY");
  return handlePictureRequest(req, {
    authenticate: async (authHeader) => {
      const client = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authHeader } } });
      const { data, error } = await client.auth.getUser();
      return error || !data?.user ? null : data.user.id;
    },
    useSlot: async (userId) => {
      const { data, error } = await admin.rpc("use_ocr_slot", { p_user_id: userId });
      return { data, error: error ? { message: error.message } : null };
    },
    callModel: apiKey ? openRouterPictureCall(apiKey, DEFAULT_PICTURE_MODEL) : null,
    checkLimit: (userId) => checkAccountLimit(admin, EDGE_LIMITS.pictureReadsPerAccount, userId),
  });
});
