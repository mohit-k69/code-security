import { assert, assertEquals } from "jsr:@std/assert@1";
import { CheckpointRouter, pathWords, pathMatchesTerms, stripComments } from "../CheckpointRouter.ts";
import { scoreRouting } from "../../../evals/routing_benchmark.ts";

const ALL_IDS = [
  "SEC-AUTH-001", "SEC-AUTHZ-001", "SEC-INPUT-001", "SEC-SECRET-001", "SEC-SESSION-001",
  "SEC-CRYPTO-001", "SEC-CONFIG-001", "SEC-XSS-001", "SEC-FILE-001", "SEC-SUPPLY-001",
];

async function checksFor(path: string, content?: string): Promise<string[]> {
  const decision = await new CheckpointRouter(ALL_IDS).routeFiles([{ path, content }]);
  return decision.isFallback ? ["FALLBACK"] : decision.selectedCheckpointIds;
}

Deno.test("routing - path words split at folders, dots, dashes and camelCase", () => {
  assertEquals(pathWords("src/services/AuthService.ts"), ["src", "services", "auth", "service", "ts"]);
  assertEquals(pathWords("lib/hash-password_util.js"), ["lib", "hash", "password", "util", "js"]);
  assert(pathMatchesTerms(pathWords("utils/hashpassword.ts"), ["password"]), "long terms match inside a word");
  assert(!pathMatchesTerms(pathWords("src/conversation.ts"), ["rsa"]), "short terms must be the whole word");
  assert(!pathMatchesTerms(pathWords("src/files.ts"), ["fs"]));
  assert(pathMatchesTerms(pathWords("src/fs.ts"), ["fs"]));
  assert(!pathMatchesTerms(pathWords("blog/authors.ts"), ["auth*", "!author*"]), "exclusions win");
  assert(pathMatchesTerms(pathWords("src/authentication.ts"), ["auth*", "!author*"]));
});

Deno.test("routing - short or common words in paths no longer run checks", async () => {
  assertEquals(await checksFor("src/components/Conversation.tsx", "export const C = () => <p>Hi</p>;"), ["FALLBACK"]);
  assert(!(await checksFor("src/lib/profileForm.tsx", "export const F = () => <form><input /></form>;")).includes("SEC-INPUT-001"));
  assert((await checksFor("src/lib/aes.ts")).includes("SEC-CRYPTO-001"));
  assert((await checksFor("server/auth/login.ts")).includes("SEC-AUTH-001"));
});

Deno.test("routing - code matches on specific signals, not bare words", async () => {
  // "key" alone is everywhere; a literal assigned to a key-named variable is a signal
  assert(!(await checksFor("src/list.tsx", "items.map((item) => <Row key={item.id} />)")).includes("SEC-SECRET-001"));
  assert((await checksFor("src/pay.ts", "const stripeApiKey = 'sk_live_abcdefghijklmnop';")).includes("SEC-SECRET-001"));
  assert((await checksFor("src/x.ts", "const t = jwt.verify(raw, secret);")).includes("SEC-SESSION-001"));
  assert((await checksFor("src/q.ts", "await db.query(`SELECT * FROM users WHERE id = ${id}`);")).includes("SEC-INPUT-001"));
  assert((await checksFor("src/c.ts", "app.use(cors({ origin: '*' }));")).includes("SEC-CONFIG-001"));
  // Relative imports are not path traversal
  assert(!(await checksFor("src/a.ts", "import { x } from '../lib/x';")).includes("SEC-FILE-001"));
});

Deno.test("routing - comments never trigger a check, URLs in strings survive", async () => {
  const code = "// TODO: jwt.verify and innerHTML here\n/* password */\nexport const url = 'https://example.com/api';";
  assertEquals(stripComments(code, "a.ts").includes("jwt"), false);
  assert(stripComments(code, "a.ts").includes("https://example.com/api"));
  assertEquals(await checksFor("src/a.ts", code), ["FALLBACK"]);
  assertEquals(stripComments("# password = 'x'\nprint(1)", "a.py").includes("password"), false);
});

Deno.test("routing - each check gets only the files that made it run", async () => {
  const decision = await new CheckpointRouter(ALL_IDS).routeFiles([
    { path: "src/components/Bio.tsx", content: "<div dangerouslySetInnerHTML={{ __html: bio }} />" },
    { path: "src/api/orders.ts", content: "export async function GET(req) { return db.order.findUnique({ where: { id } }); }" },
    { path: "package.json", content: '{ "dependencies": { "react": "^18.0.0" } }' },
  ]);
  assertEquals(decision.filesByCheckpoint["SEC-XSS-001"], ["src/components/Bio.tsx"]);
  assertEquals(decision.filesByCheckpoint["SEC-SUPPLY-001"], ["package.json"]);
  assert(decision.filesByCheckpoint["SEC-AUTHZ-001"].includes("src/api/orders.ts"));
  assert(!decision.filesByCheckpoint["SEC-AUTHZ-001"].includes("src/components/Bio.tsx"));
});

Deno.test("routing - request handlers get access and input checks, pasted routes do not", async () => {
  const route = "app.get('/orders', (req, res) => res.json(list));";
  const repo = await checksFor("server/index.js", route);
  assert(repo.includes("SEC-AUTHZ-001") && repo.includes("SEC-INPUT-001"));
  const paste = await new CheckpointRouter(ALL_IDS).routeFiles([{ path: "snippet-1", content: route }], true);
  assertEquals(paste.selectedCheckpointIds, []);
});

Deno.test("routing - no file matches anything: every check runs (fail-open)", async () => {
  const decision = await new CheckpointRouter(ALL_IDS).routeFiles([{ path: "docs/notes.txt", content: "hello" }]);
  assert(decision.isFallback);
  assertEquals(decision.selectedCheckpointIds.length, ALL_IDS.length);
  assertEquals(decision.filesByCheckpoint, {});
});

Deno.test("routing benchmark - every eval scenario that should fail reaches its check", async () => {
  const scores = await scoreRouting();
  const fail = scores.reduce((n, s) => n + s.failScenarios, 0);
  const repo = scores.reduce((n, s) => n + s.repoHits, 0);
  const fallbacks = scores.reduce((n, s) => n + s.repoFallbacks, 0);
  const paste = scores.reduce((n, s) => n + s.pasteHits, 0);
  assertEquals(repo, fail, `repository scans: ${scores.flatMap((s) => s.misses.filter((m) => m.startsWith("repo:"))).join(", ")}`);
  assertEquals(fallbacks, 0, "no scenario needs the run-everything fallback");
  assert(paste >= fail - 3, `paste recall ${paste}/${fail}`);
  for (const s of scores) assert(s.avgRepoChecks <= 5, `${s.checkpointId} runs ${s.avgRepoChecks.toFixed(1)} checks on average`);
});
