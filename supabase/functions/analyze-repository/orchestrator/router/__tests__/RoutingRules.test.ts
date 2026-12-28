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

Deno.test("routing - request handlers get login, access and input checks, synced, uploaded or pasted", async () => {
  const route = "app.get('/orders', (req, res) => res.json(list));";
  const repo = await checksFor("server/index.js", route);
  assert(repo.includes("SEC-AUTH-001") && repo.includes("SEC-AUTHZ-001") && repo.includes("SEC-INPUT-001"));
  // Pasted code goes through the same rules. Its name (snippet.js) says nothing more, so it
  // gets the route's checks; a synced file's name can add more (here "server").
  const paste = await checksFor("snippet.js", route);
  for (const id of ["SEC-AUTH-001", "SEC-AUTHZ-001", "SEC-INPUT-001"]) assert(paste.includes(id), `paste selects ${id}`);
  for (const id of paste) assert(repo.includes(id), `synced file also selects ${id}`);
  // An uploaded file keeps its name: the same file gets exactly the synced decision.
  assertEquals(await checksFor("server/index.js", route), repo);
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

Deno.test("routing - hand-offs: the check a prompt hands a topic to always runs", async () => {
  const route = async (path: string, content: string, paste: boolean) =>
    (await new CheckpointRouter(ALL_IDS).routeFiles([{ path: paste ? "snippet-0" : path, content }], paste)).selectedCheckpointIds;
  const cases: Array<[string, string, string, string]> = [
    // Authorization leaves "no login check at all" to Authentication
    ["src/routes/projects.ts", "app.delete('/api/projects/:id', async (req, res) => { await db.query('DELETE FROM projects WHERE id = $1', [req.params.id]); res.sendStatus(204); });", "SEC-AUTH-001", "unprotected express route"],
    ["app/api/projects/route.ts", "export async function DELETE(request: Request) { const { id } = await request.json(); await prisma.project.delete({ where: { id } }); return Response.json({ ok: true }); }", "SEC-AUTH-001", "unprotected Next.js route"],
    // Authentication leaves hashing and timing-safe comparison to Cryptography
    ["src/login.ts", "const user = await findUser(email);\nif (user && user.password === password) { return createSession(user); }", "SEC-CRYPTO-001", "plain password comparison"],
    // Cryptography leaves hard-coded keys to Secrets Management
    ["src/vault.ts", "const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from('0123456789abcdef0123456789abcdef'), iv);", "SEC-SECRET-001", "literal cipher key"],
    // Authentication, Authorization and Secrets leave JWT checks to Session & JWT
    ["src/mw.ts", "const claims = jwt.decode(token); req.user = claims;", "SEC-SESSION-001", "jwt.decode"],
    // Session & JWT leaves hard-coded signing secrets to Secrets Management
    ["src/token.ts", "return jwt.sign({ id: user.id }, 'my-super-secret-signing-key');", "SEC-SECRET-001", "literal JWT secret"],
  ];
  for (const [path, content, owner, name] of cases) {
    // Pasted routes are routed on what they do (see "request handlers get access and input checks")
    for (const paste of owner === "SEC-AUTH-001" ? [false] : [false, true]) {
      const selected = await route(path, content, paste);
      assert(selected.includes(owner), `${name} (${paste ? "paste" : "repo"}) should run ${owner}, got ${selected.join(", ")}`);
    }
  }
});

Deno.test("routing - hand-offs do not fire on ordinary code", async () => {
  const selected = await checksFor("src/utils/format.ts", "export const formatPrice = (n: number) => `$${n.toFixed(2)}`;");
  assert(!selected.includes("SEC-AUTH-001") && !selected.includes("SEC-CRYPTO-001") && !selected.includes("SEC-SECRET-001"));
  assert(!(await checksFor("src/ui/PasswordField.tsx", "export const PasswordField = () => <input type=\"password\" />;")).includes("SEC-CRYPTO-001"));
});

Deno.test("routing - passwords checked or saved through the database reach the password-storage check", async () => {
  for (const code of [
    "const rows = await db.query(`SELECT * FROM users WHERE email = '${email}' AND password = '${password}'`);",
    "db.query('SELECT id FROM users WHERE email = ? AND password = ?', [email, password]);",
    "await pool.query('INSERT INTO users (email, password) VALUES ($1, $2)', [email, password]);",
    "await User.create({ email, password });",
  ]) {
    assert((await checksFor("server.js", code)).includes("SEC-CRYPTO-001"), code);
  }
  // Reading a password field from a form is not enough on its own
  assert(!(await checksFor("form.js", "const password = req.body.password;")).includes("SEC-CRYPTO-001"));
});

Deno.test("every content pattern stays fast on long text built to trip it", async () => {
  const { DEFAULT_ROUTING_RULES } = await import("../defaultRoutingRules.ts");
  // Each of these once kept one pattern busy for 6 to 30 seconds at 200,000 characters.
  const pieces = ["  SELECT ", "\tSELECT ", "..SELECT ", "1secret", "api_keysecret", "api_key", "console.log(`",
    "console.log(", "curl =", "curl ", "createCipheriv(`", "import "];
  const N = 100_000;
  for (const piece of pieces) {
    const text = piece.repeat(Math.ceil(N / piece.length));
    for (const rule of DEFAULT_ROUTING_RULES) {
      for (const [i, pattern] of (rule.contentPatterns ?? []).entries()) {
        const start = performance.now();
        pattern.test(text);
        const ms = performance.now() - start;
        assert(ms < 1500, `${rule.name} pattern ${i} took ${Math.round(ms)} ms on ${JSON.stringify(piece)} repeated`);
      }
    }
  }
});
