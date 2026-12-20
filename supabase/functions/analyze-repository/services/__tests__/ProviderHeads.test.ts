/**
 * GitLab and Bitbucket: the live code on the default branch (for whole-project
 * scans and the "Whole project" card), paged file listings, and PR fields the
 * picker shows. Uses a fake fetch; no network.
 */
import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { GitlabService } from "../GitlabService.ts";
import { BitbucketService } from "../BitbucketService.ts";

type Route = [RegExp, (url: string) => Response];

function withFetch(routes: Route[], fn: (calls: string[]) => Promise<void>) {
  return async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      const route = routes.find(([pattern]) => pattern.test(url));
      if (!route) return Promise.resolve(new Response("not found", { status: 404, statusText: "Not Found" }));
      const res = route[1](url);
      Object.defineProperty(res, "url", { value: url });
      return Promise.resolve(res);
    }) as typeof fetch;
    try {
      await fn(calls);
    } finally {
      globalThis.fetch = original;
    }
  };
}

const json = (body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });

// ---------------------------------------------------------------- GitLab

Deno.test("GitLab: default branch head reads the project and its branch", withFetch([
  [/\/projects\/grp%2Fsub%2Fapp\/repository\/branches\/main$/, () => json({ commit: { id: "abc123" } })],
  [/\/projects\/grp%2Fsub%2Fapp$/, () => json({ default_branch: "main", web_url: "https://gitlab.com/grp/sub/app" })],
], async () => {
  const head = await new GitlabService("t").getDefaultBranchHead("sub", "grp/sub/app");
  assertEquals(head, { branch: "main", sha: "abc123", url: "https://gitlab.com/grp/sub/app" });
}));

Deno.test("GitLab: an empty project has no head", withFetch([
  [/\/projects\/grp%2Fapp$/, () => json({ default_branch: null, empty_repo: true })],
], async () => {
  await assertRejects(() => new GitlabService("t").getDefaultBranchHead("grp", "grp/app"), Error, "no commits");
}));

Deno.test("GitLab: file tree follows the next-page link", withFetch([
  [/\/repository\/tree\?.*page_token=p2/, () => json([{ type: "blob", path: "src/b.ts" }, { type: "tree", path: "src" }])],
  [/\/repository\/tree\?/, () =>
    json([{ type: "blob", path: "src/a.ts" }, { type: "blob", path: "logo.png" }], {
      link: '<https://gitlab.com/api/v4/projects/1/repository/tree?page_token=p2&pagination=keyset>; rel="next"',
    })],
  [/\/repository\/files\/src%2F(a|b)\.ts\/raw/, (url) => new Response(url.includes("a.ts") ? "A" : "B")],
], async () => {
  const files = await new GitlabService("t").getRepositoryFiles("grp", "grp/app", "sha1", (p) => p.endsWith(".ts"));
  assertEquals(files, [{ path: "src/a.ts", content: "A" }, { path: "src/b.ts", content: "B" }]);
}));

Deno.test("GitLab: a next-page link to another host is not followed", withFetch([
  [/\/repository\/tree\?/, () =>
    json([{ type: "blob", path: "a.ts" }], { link: '<https://evil.example/steal?x=1>; rel="next"' })],
  [/\/repository\/files\/a\.ts\/raw/, () => new Response("A")],
], async (calls) => {
  const files = await new GitlabService("t").getRepositoryFiles("grp", "grp/app", "sha1", () => true);
  assertEquals(files.map((f) => f.path), ["a.ts"]);
  assertEquals(calls.some((u) => u.includes("evil.example")), false);
}));

// ---------------------------------------------------------------- Bitbucket

Deno.test("Bitbucket: default branch head reads mainbranch and its commit", withFetch([
  [/\/repositories\/ws\/app\/refs\/branches\/main$/, () => json({ target: { hash: "fullhash" } })],
  [/\/repositories\/ws\/app$/, () => json({ mainbranch: { name: "main" }, links: { html: { href: "https://bitbucket.org/ws/app" } } })],
], async () => {
  const head = await new BitbucketService("t").getDefaultBranchHead("ws", "app");
  assertEquals(head, { branch: "main", sha: "fullhash", url: "https://bitbucket.org/ws/app" });
}));

Deno.test("Bitbucket: an empty repository has no head", withFetch([
  [/\/repositories\/ws\/app$/, () => json({ links: {} })],
], async () => {
  await assertRejects(() => new BitbucketService("t").getDefaultBranchHead("ws", "app"), Error, "no commits");
}));

Deno.test("Bitbucket: file listing follows next pages and keeps slashes in paths", withFetch([
  [/\/src\/sha1\/\?page=2/, () => json({ values: [{ type: "commit_file", path: "src/api/b.ts" }] })],
  [/\/src\/sha1\/\?pagelen=100/, () =>
    json({
      values: [{ type: "commit_directory", path: "src" }, { type: "commit_file", path: "src/a.ts" }],
      next: "https://api.bitbucket.org/2.0/repositories/ws/app/src/sha1/?page=2",
    })],
  [/\/src\/sha1\/src\/(a|api\/b)\.ts$/, (url) => new Response(url.endsWith("a.ts") ? "A" : "B")],
], async () => {
  const files = await new BitbucketService("t").getRepositoryFiles("ws", "app", "sha1", (p) => p.endsWith(".ts"));
  assertEquals(files, [{ path: "src/a.ts", content: "A" }, { path: "src/api/b.ts", content: "B" }]);
}));

Deno.test("Bitbucket: open PRs are newest first and keep the draft flag", withFetch([
  [/\/pullrequests\?state=OPEN&sort=-updated_on/, () =>
    json({
      values: [{
        id: 7, title: "Add login", state: "OPEN", draft: true, created_on: "c", updated_on: "u",
        links: { html: { href: "https://bitbucket.org/ws/app/pull-requests/7" } },
        author: { display_name: "Dev" }, source: { branch: { name: "feat" }, commit: { hash: "abc" } },
        destination: { branch: { name: "main" } },
      }],
    })],
], async () => {
  const [pr] = await new BitbucketService("t").getOpenPullRequests("ws", "app");
  assertEquals([pr.number, pr.draft, pr.state, pr.head.ref, pr.head.sha], [7, true, "open", "feat", "abc"]);
}));
