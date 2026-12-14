import { createOAuthCallbackHandler } from "../../_lib/oauth.js";
import { timedFetch } from "../../_lib/providers.js";

/**
 * GET /api/auth/gitlab/callback: completes the GitLab OAuth flow started by
 * /api/auth/gitlab/init. On success the user is sent back to
 * `/sync?workflow=gitlab&gitlab_connected=true` on the origin recorded at init.
 */
export default createOAuthCallbackHandler({
  provider: "gitlab",
  exchangeCode: ({ code, origin, credentials }) =>
    timedFetch("https://gitlab.com/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
        grant_type: "authorization_code",
        // Must equal the redirect_uri sent by init, which is built from the same stored origin.
        redirect_uri: `${origin}/api/auth/gitlab/callback`,
      }),
    }),
});
