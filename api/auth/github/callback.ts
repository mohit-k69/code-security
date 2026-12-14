import { createOAuthCallbackHandler } from "../../_lib/oauth.js";
import { timedFetch } from "../../_lib/providers.js";

/** GET /api/auth/github/callback: completes the GitHub integration OAuth flow started by `github-init`. */
export default createOAuthCallbackHandler({
  provider: "github",
  exchangeCode: ({ code, credentials }) =>
    timedFetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        code,
      }),
    }),
});
