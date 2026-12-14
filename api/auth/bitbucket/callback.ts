import { basicAuthHeader, timedFetch } from "../../_lib/providers.js";
import { BITBUCKET_REDIRECT_URI, createOAuthCallbackHandler } from "../../_lib/oauth.js";

/** GET /api/auth/bitbucket/callback: completes the Bitbucket OAuth flow started by /api/auth/bitbucket/init. */
export default createOAuthCallbackHandler({
  provider: "bitbucket",
  exchangeCode: ({ code, credentials }) =>
    timedFetch("https://bitbucket.org/site/oauth2/access_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        // Bitbucket authenticates the client with HTTP Basic, not body credentials.
        Authorization: basicAuthHeader(credentials),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: BITBUCKET_REDIRECT_URI,
      }).toString(),
    }),
});
