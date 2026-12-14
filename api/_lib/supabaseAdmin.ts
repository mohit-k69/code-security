import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { getBearerToken, sendJson, type ApiRequest, type ApiResponse } from "./http.js";

let cachedAdminClient: SupabaseClient | null = null;

function readServiceRoleKey(): string | undefined {
  return (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.SERVICE_ROLE_KEY ||
    process.env.SUPABASE_ADMIN_KEY
  );
}

/**
 * Returns a cached service-role Supabase client, or null when the server is not
 * configured. The client bypasses RLS: only use it after authenticating the
 * caller and always scope queries by the authenticated user's id.
 */
export function getSupabaseAdmin(): SupabaseClient | null {
  if (cachedAdminClient) return cachedAdminClient;

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = readServiceRoleKey();
  if (!url || !serviceKey || url.includes("placeholder")) return null;

  cachedAdminClient = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  return cachedAdminClient;
}

export interface AuthenticatedRequest {
  user: User;
  admin: SupabaseClient;
}

/**
 * Verifies the caller's Supabase access token. On failure it writes the error
 * response itself and returns null, so handlers can simply `if (!auth) return;`.
 */
export async function authenticateRequest(
  req: ApiRequest,
  res: ApiResponse,
  admin: SupabaseClient | null,
): Promise<AuthenticatedRequest | null> {
  const token = getBearerToken(req);
  if (!token) {
    sendJson(res, 401, { error: "No authorization header" });
    return null;
  }
  if (!admin) {
    sendJson(res, 503, { error: "Service unavailable: admin client not configured" });
    return null;
  }

  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) {
    sendJson(res, 401, { error: "Unauthorized" });
    return null;
  }
  return { user: data.user, admin };
}

/** Test seam: replaces the cached admin client (pass null to reset). Not used in production code paths. */
export function __setSupabaseAdminForTests(client: SupabaseClient | null): void {
  cachedAdminClient = client;
}
