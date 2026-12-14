import { BITBUCKET_REDIRECT_URI, createOAuthInitHandler } from "../../_lib/oauth.js";

/** POST /api/auth/bitbucket/init: returns the Bitbucket authorize URL for the signed-in user. */
export default createOAuthInitHandler({
  provider: "bitbucket",
  buildAuthorizeUrl: ({ clientId, state }) => {
    const url = new URL("https://bitbucket.org/site/oauth2/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", BITBUCKET_REDIRECT_URI);
    url.searchParams.set("state", state);
    // `repository` is required by fetch-bitbucket-repos; all scopes are read-only.
    url.searchParams.set("scope", "account repository pullrequest");
    return url;
  },
});
