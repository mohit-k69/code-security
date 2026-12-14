import { createOAuthInitHandler } from "../../_lib/oauth.js";

/** POST /api/auth/gitlab/init: returns the GitLab authorize URL for the signed-in user. */
export default createOAuthInitHandler({
  provider: "gitlab",
  buildAuthorizeUrl: ({ clientId, state, origin }) => {
    const url = new URL("https://gitlab.com/oauth/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", `${origin}/api/auth/gitlab/callback`);
    url.searchParams.set("state", state);
    // Read-only scopes: Cody never writes to repositories.
    url.searchParams.set("scope", "read_user read_api read_repository");
    return url;
  },
});
