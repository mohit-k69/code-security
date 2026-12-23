/**
 * GitLab and Bitbucket: the live code on the default branch (for whole-project
 * scans and the "Whole project" card), paged file listings, and PR fields the
 * picker shows. All three providers: every page of a PR's changed files, and a
 * failed listing is an error rather than an empty project. Uses a fake fetch; no network.
 */
import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { GitlabService } from "../GitlabService.ts";
import { BitbucketService } from "../BitbucketService.ts";
import { GithubService } from "../GithubService.ts";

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

// ---------------------------------------------------------------- Changed files and failed listings

const names = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `src/f${from + i}.ts`);

Deno.test("GitHub: a PR's changed files are read past the first 100", withFetch([
  [/\/pulls\/9\/files\?per_page=100&page=1$/, () => json(names(100).map((filename) => ({ filename, status: "modified" })))],
  [/\/pulls\/9\/files\?per_page=100&page=2$/, () => json(names(3, 100).map((filename) => ({ filename, status: "added" })))],
], async (calls) => {
  const files = await new GithubService("t").getChangedFiles("o", "r", 9);
  assertEquals(files.length, 103);
  assertEquals(files[102].filename, "src/f102.ts");
  assertEquals(calls.length, 2);
}));

Deno.test("GitHub: a PR with fewer than 100 files takes one call", withFetch([
  [/\/pulls\/9\/files\?per_page=100&page=1$/, () => json(names(2).map((filename) => ({ filename, status: "modified" })))],
], async (calls) => {
  assertEquals((await new GithubService("t").getChangedFiles("o", "r", 9)).length, 2);
  assertEquals(calls.length, 1);
}));

Deno.test("GitLab: a merge request's changed files follow the next-page link", withFetch([
  [/\/merge_requests\/4\/diffs\?.*page=2/, () => json([{ new_path: "src/b.ts", diff: "+x" }])],
  [/\/merge_requests\/4\/diffs\?per_page=100$/, () =>
    json([{ new_path: "src/a.ts", new_file: true, diff: "+a" }], {
      link: '<https://gitlab.com/api/v4/projects/grp%2Fapp/merge_requests/4/diffs?page=2&per_page=100>; rel="next"',
    })],
], async () => {
  const files = await new GitlabService("t").getChangedFiles("grp", "grp/app", 4);
  assertEquals(files.map((f) => [f.filename, f.status]), [["src/a.ts", "added"], ["src/b.ts", "modified"]]);
}));

Deno.test("Bitbucket: a PR's changed files follow next pages on the same host only", withFetch([
  [/\/diffstat\?page=2/, () =>
    json({ values: [{ status: "added", new: { path: "src/b.ts" } }], next: "https://evil.example/diffstat?page=3" })],
  [/\/pullrequests\/5\/diffstat\?pagelen=100$/, () =>
    json({
      values: [{ status: "modified", new: { path: "src/a.ts" }, lines_added: 2 }],
      next: "https://api.bitbucket.org/2.0/repositories/ws/app/pullrequests/5/diffstat?page=2",
    })],
], async (calls) => {
  const files = await new BitbucketService("t").getChangedFiles("ws", "app", 5);
  assertEquals(files.map((f) => f.filename), ["src/a.ts", "src/b.ts"]);
  assertEquals(calls.some((u) => u.includes("evil.example")), false);
}));

Deno.test("GitHub: a failed file listing is an error, not an empty project", withFetch([], async () => {
  await assertRejects(() => new GithubService("t").getRepositoryFiles("o", "r", "sha1", () => true), Error);
}));

Deno.test("GitLab: a failed file listing is an error, not an empty project", withFetch([], async () => {
  await assertRejects(() => new GitlabService("t").getRepositoryFiles("grp", "grp/app", "sha1", () => true), Error);
}));

Deno.test("Bitbucket: a failed file listing is an error, not an empty project", withFetch([], async () => {
  await assertRejects(() => new BitbucketService("t").getRepositoryFiles("ws", "app", "sha1", () => true), Error);
}));

Deno.test("GitHub: one file that fails to download is skipped, the rest are read", withFetch([
  [/\/git\/trees\/sha1\?recursive=1$/, () => json({ tree: [{ type: "blob", path: "a.ts" }, { type: "blob", path: "b.ts" }] })],
  [/\/contents\/a\.ts\?ref=sha1$/, () => new Response("A")],
], async () => {
  const files = await new GithubService("t").getRepositoryFiles("o", "r", "sha1", () => true);
  assertEquals(files, [{ path: "a.ts", content: "A" }]);
}));

Deno.test("GitLab and Bitbucket: a listing reply with no file list is an error, not an empty project", withFetch([
  [/\/repository\/tree\?/, () => json({ message: "unexpected" })],
  [/\/src\/sha1\/\?pagelen=100/, () => json({ error: "unexpected" })],
], async () => {
  await assertRejects(() => new GitlabService("t").getRepositoryFiles("grp", "grp/app", "sha1", () => true), Error, "no file list");
  await assertRejects(() => new BitbucketService("t").getRepositoryFiles("ws", "app", "sha1", () => true), Error, "no file list");
}));
