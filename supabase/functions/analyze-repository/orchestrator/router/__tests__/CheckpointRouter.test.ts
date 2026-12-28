// ─── CheckpointRouter Unit Tests ────────────────────────────────
// Verifies deterministic routing, fallback behavior,
// multi-match union, and data-driven configurability.

import { CheckpointRouter } from "../CheckpointRouter.ts";
import type { RoutingRule } from "../types.ts";

// ─── Test Helpers ───────────────────────────────────────────────

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (!condition) {
    console.error(`  ❌ FAIL: ${message}`);
    failed++;
  } else {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  }
}

/** Whether a routing rule (not the fail-open fallback) picked this checkpoint. */
function pickedByRule(decision: { explanation: string[] }, id: string): boolean {
  return decision.explanation.some(e => e.startsWith("Rule ") && e.includes(id));
}

// All 10 checkpoint IDs from the registry
const ALL_IDS = [
  "SEC-AUTH-001",
  "SEC-AUTHZ-001",
  "SEC-INPUT-001",
  "SEC-SECRET-001",
  "SEC-SESSION-001",
  "SEC-CRYPTO-001",
  "SEC-CONFIG-001",
  "SEC-XSS-001",
  "SEC-FILE-001",
  "SEC-SUPPLY-001",
];

console.log("\n═══════════════════════════════════════════════════");
console.log("  CheckpointRouter Unit Tests");
console.log("═══════════════════════════════════════════════════\n");

// ── Test 1: Authentication changes ──────────────────────────────
console.log("── Test 1: Authentication changes ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["src/services/AuthService.ts", "src/utils/logger.ts"]);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Auth checkpoint selected");
  assert(!decision.isFallback, "Not a fallback");
  assert(decision.explanation.length > 0, "Explanation provided");
}

// ── Test 2: Frontend-only changes ───────────────────────────────
console.log("\n── Test 2: Frontend-only changes ──");
{
  // React escapes what it renders, so a .tsx file alone is no reason to run the XSS check:
  // the code decides.
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.routeFiles([
    { path: "src/components/Dashboard.tsx", content: "export const Dashboard = ({ bio }) => <div dangerouslySetInnerHTML={{ __html: bio }} />;" },
    { path: "src/pages/Home.jsx", content: "export default function Home() { return <h1>Welcome</h1>; }" },
  ]);
  assert(decision.selectedCheckpointIds.includes("SEC-XSS-001"), "XSS checkpoint selected for dangerouslySetInnerHTML");
  assert(JSON.stringify(decision.filesByCheckpoint["SEC-XSS-001"]) === JSON.stringify(["src/components/Dashboard.tsx"]), "XSS reviews only the file that renders raw HTML");
  assert(!decision.selectedCheckpointIds.includes("SEC-SUPPLY-001"), "Supply chain NOT selected");
  assert(!decision.isFallback, "Not a fallback");
}

// ── Test 3: Dependency updates ──────────────────────────────────
console.log("\n── Test 3: Dependency updates ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["package.json", "package-lock.json"]);
  assert(decision.selectedCheckpointIds.includes("SEC-SUPPLY-001"), "Supply chain selected");
  assert(!decision.isFallback, "Not a fallback");
}

// ── Test 4: Configuration changes ───────────────────────────────
console.log("\n── Test 4: Configuration changes ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["infra/Dockerfile", "infra/nginx.conf"]);
  assert(decision.selectedCheckpointIds.includes("SEC-CONFIG-001"), "Config checkpoint selected");
  assert(!decision.isFallback, "Not a fallback");
}

// ── Test 5: Multiple simultaneous matches ───────────────────────
console.log("\n── Test 5: Multiple simultaneous matches ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.routeFiles([
    { path: "src/auth/login.ts" },                                              // Auth
    { path: "src/components/Form.tsx", content: "el.innerHTML = userInput;" },  // XSS
    { path: "package.json" },                                                   // Supply chain
    { path: ".env.production" },                                                // Secrets
  ]);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Auth selected");
  assert(decision.selectedCheckpointIds.includes("SEC-XSS-001"), "XSS selected");
  assert(decision.selectedCheckpointIds.includes("SEC-SUPPLY-001"), "Supply chain selected");
  assert(decision.selectedCheckpointIds.includes("SEC-SECRET-001"), "Secrets selected");
  assert(!decision.isFallback, "Not a fallback");
  // Verify no duplicates
  const unique = new Set(decision.selectedCheckpointIds);
  assert(unique.size === decision.selectedCheckpointIds.length, "No duplicate checkpoint IDs");
}

// ── Test 6: Unknown file types → fail open ──────────────────────
console.log("\n── Test 6: Unknown file types → fail open ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["docs/README.md", "LICENSE", "CHANGELOG.txt"]);
  assert(decision.isFallback, "Fallback triggered for unknown files");
  assert(decision.selectedCheckpointIds.length === ALL_IDS.length, "All checkpoints selected");
  assert(decision.skippedCheckpointIds.length === 0, "None skipped");
}

// ── Test 7: Nothing to review → no check (same for every kind of scan) ──
console.log("\n── Test 7: Nothing to review ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route([]);
  assert(decision.selectedCheckpointIds.length === 0, "No files: no check runs");
  assert(decision.noCode === true, "No files: marked as no code");
  const deletedOnly = await router.routeFiles([{ path: "src/utils/format.ts", content: "" }]);
  assert(deletedOnly.selectedCheckpointIds.length === 0, "Deleted file whose name matches no rule: no check runs");
  const deletedAuth = await router.routeFiles([{ path: "src/middleware/auth.ts", content: "" }]);
  assert(deletedAuth.selectedCheckpointIds.includes("SEC-AUTH-001"), "Deleted auth file: its name still routes");
}

// ── Test 8: Case insensitive matching ───────────────────────────
console.log("\n── Test 8: Case insensitive matching ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["src/Services/AuthService.TS", "Dockerfile"]);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Auth matched case-insensitively");
  assert(decision.selectedCheckpointIds.includes("SEC-CONFIG-001"), "Config matched case-insensitively");
}

// ── Test 9: Skipped checkpoints are correct ─────────────────────
console.log("\n── Test 9: Skipped checkpoints are correct ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["package.json"]);
  assert(decision.skippedCheckpointIds.length === ALL_IDS.length - decision.selectedCheckpointIds.length, "Skipped count = total - selected");
  assert(!decision.skippedCheckpointIds.includes("SEC-SUPPLY-001"), "Supply chain NOT in skipped list");
}

// ── Test 10: Custom routing rules ───────────────────────────────
console.log("\n── Test 10: Custom routing rules ──");
{
  const customRules: RoutingRule[] = [
    { name: "Custom", fileMatchPatterns: ["magic"], contentMatchPatterns: ["magic"], checkpointIds: ["SEC-AUTH-001", "SEC-XSS-001"] },
  ];
  const router = new CheckpointRouter(ALL_IDS, customRules);
  const decision = await router.route(["src/magic-handler.ts"]);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Custom rule selected Auth");
  assert(decision.selectedCheckpointIds.includes("SEC-XSS-001"), "Custom rule selected XSS");
  assert(decision.selectedCheckpointIds.length === 2, "Only 2 checkpoints selected by custom rule");
}

// ── Test 11: Deterministic output ───────────────────────────────
console.log("\n── Test 11: Deterministic output ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const files = ["src/auth/login.ts", "package.json"];
  const d1 = await router.route(files);
  const d2 = await router.route(files);
  assert(JSON.stringify(d1.selectedCheckpointIds) === JSON.stringify(d2.selectedCheckpointIds), "Same input produces same selected output");
  assert(JSON.stringify(d1.skippedCheckpointIds) === JSON.stringify(d2.skippedCheckpointIds), "Same input produces same skipped output");
  assert(d1.isFallback === d2.isFallback, "Same fallback status");
}

// ── Test 12: Explanation is human-readable ──────────────────────
console.log("\n── Test 12: Explanation is human-readable ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["src/auth/login.ts"]);
  assert(decision.explanation.some(e => e.includes("Authentication")), "Explanation mentions rule name");
  assert(decision.explanation.some(e => e.includes("SEC-AUTH-001")), "Explanation mentions checkpoint ID");
  assert(decision.explanation.some(e => e.includes("login")), "Explanation mentions matched file");
}

// ── Test 13: Cryptography changes ───────────────────────────────
console.log("\n── Test 13: Cryptography changes ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["lib/encryption.ts", "utils/hashPassword.ts"]);
  assert(decision.selectedCheckpointIds.includes("SEC-CRYPTO-001"), "Crypto checkpoint selected");
}

// ── Test 14: File upload changes ────────────────────────────────
console.log("\n── Test 14: File upload changes ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["api/uploadHandler.ts", "services/fileStorage.ts"]);
  assert(decision.selectedCheckpointIds.includes("SEC-FILE-001"), "File security checkpoint selected");
}

// ── Test 15: Paste Code with jwt.verify() routes to Session ──
console.log("\n── Test 15: Paste Code with jwt.verify() ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["const token = jwt.verify(t, 'secret');"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-SESSION-001"), "Session & JWT selected");
  assert(!decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Auth NOT selected");
}

// ── Test 16: Paste Code with concrete SQL query ──
console.log("\n── Test 16: Paste Code with SQL query ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["db.query(`SELECT * FROM users WHERE id = ${id}`)"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-INPUT-001"), "Input Validation selected");
}

// ── Test 17: Paste Code with XSS sink ──
console.log("\n── Test 17: Paste Code with XSS sink ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["res.send(html);"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-XSS-001"), "XSS selected for res.send(html)");
  
  const d2 = await router.route(["res.send(\"<h1>\" + req.query.name + \"</h1>\")"], true);
  assert(d2.selectedCheckpointIds.includes("SEC-XSS-001"), "XSS selected for res.send(\"<h1>...\")");
  
  const d3 = await router.route(["res.send(`<h1>${req.query.name}</h1>`)"], true);
  assert(d3.selectedCheckpointIds.includes("SEC-XSS-001"), "XSS selected for res.send(`<h1>...`)");
  
  const d4 = await router.route(["res.send(\"hello\")"], true);
  assert(!pickedByRule(d4, "SEC-XSS-001"), "XSS rule does not fire for generic res.send(\"hello\")");
}

// ── Test 18: Paste Code with helmet() / CORS / TLS ──
console.log("\n── Test 18: Paste Code with config ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.use(helmet()); app.use(cors());"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-CONFIG-001"), "Config selected");
}

// ── Test 19: A pasted route gets the same checks as a synced route ──
console.log("\n── Test 19: Pasted route handler ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.get('/health', (req, res) => res.json({status: 'ok'})); app.listen(3000);"], true);
  assert(!decision.isFallback, "A route matches the request-handler rule");
  for (const id of ["SEC-AUTH-001", "SEC-AUTHZ-001", "SEC-INPUT-001"]) {
    assert(decision.selectedCheckpointIds.includes(id), `Pasted route selects ${id}`);
  }
  const synced = await router.routeFiles([{ path: "server/health.ts", content: "app.get('/health', (req, res) => res.json({status: 'ok'})); app.listen(3000);" }]);
  for (const id of decision.selectedCheckpointIds) {
    assert(synced.selectedCheckpointIds.includes(id), `Synced copy of the route also selects ${id}`);
  }
}

// ── Test 20: Implicit AuthZ: userService.deleteUser ──
console.log("\n── Test 20: Implicit AuthZ routing ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["userService.deleteUser(userId)"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTHZ-001"), "AuthZ selected for deleteUser");
}

// ── Test 21: A generic pasted route is a request handler like any synced one ──
console.log("\n── Test 21: Generic route without keywords ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.get('/dashboard', (req, res) => res.json({}));"], true);
  assert(decision.explanation.some(e => e.startsWith('Rule "Request Handlers"')), "Request-handler rule matched");
  assert(decision.explanation.some(e => e.startsWith('Rule "Hand-off: request handlers need a login check"')), "Login hand-off matched");
  assert(decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Authentication reviews the pasted route");
}

// ── Test 22: Comments with security keywords do not trigger routing ──
console.log("\n── Test 22: Comments do not trigger routing ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["// Need to add authorization and jwt and deleteuser here\napp.get('/health', (req, res) => res.send('ok'));"], true);
  const rules = decision.explanation.filter(e => e.startsWith("Rule ")).map(e => e.split('"')[1]);
  assert(rules.every(r => r === "Request Handlers" || r === "Hand-off: request handlers need a login check"), `Only the route itself matched (${rules.join(", ")})`);
  assert(!decision.selectedCheckpointIds.includes("SEC-SESSION-001"), "jwt in a comment does not select Session");
}

// ── Test 23: Paste Code with command execution ──
console.log("\n── Test 23: Paste Code with command execution ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["exec('ping -c 4 ' + req.body.ip)"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-INPUT-001"), "Command execution selected SEC-INPUT-001");
  const d2 = await router.route(["child_process.execSync('ls')"], true);
  assert(d2.selectedCheckpointIds.includes("SEC-INPUT-001"), "child_process selected SEC-INPUT-001");
  const d3 = await router.route(["eval(req.body.code)"], true);
  assert(d3.selectedCheckpointIds.includes("SEC-INPUT-001"), "eval selected SEC-INPUT-001");
}


// ── Test 24: Pasted code with no rule match, and pasted text with no code ──
console.log("\n── Test 24: Paste fail-open and comment-only paste ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const d1 = await router.route(["const total = items.reduce((sum, item) => sum + item.price, 0);"], true);
  assert(d1.isFallback && d1.selectedCheckpointIds.length === ALL_IDS.length, "Code matching no rule runs every check");
  assert(d1.explanation.some(e => e.includes("fail-open")), "Explanation says fail-open");

  const d2 = await router.route(["// TODO: add login here\n/* jwt, password, admin */\n\n"], true);
  assert(d2.selectedCheckpointIds.length === 0, "Only comments: no check runs");
  assert(d2.explanation.some(e => e.includes("no code")), "Explanation says there is no code");

  const d3 = await router.route(["exec('ls')"], true);
  assert(!d3.isFallback && d3.selectedCheckpointIds.includes("SEC-INPUT-001"), "A rule match still picks only its checks");
}
// ── Test 25: tc_004 pure JWT helper routes to SEC-SESSION-001 but NOT SEC-AUTH-001 ──
console.log("\n── Test 25: tc_004 pure JWT helper ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["function generateToken(user) { return jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' }); }"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-SESSION-001"), "Session & JWT selected for jwt.sign");
  assert(decision.selectedCheckpointIds.includes("SEC-SECRET-001"), "Secrets selected due to JWT_SECRET");
  assert(!decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Auth NOT selected for pure token helper");
}

// ── Test 26: tc_030 genuine authentication routes to SEC-AUTH-001 ──
console.log("\n── Test 26: tc_030 genuine authentication ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.post('/login', (req, res) => { const pass = req.body.password; jwt.sign({ user: 'admin' }, 'secret'); });"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTH-001"), "Auth selected due to login/password keywords");
  assert(decision.selectedCheckpointIds.includes("SEC-SESSION-001"), "Session & JWT selected due to jwt.sign");
}

// ── Test 27: Session/JWT selected for generic token verification wrappers ──
console.log("\n── Test 27: Session/JWT selected for generic token verification wrappers ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const cases = [
    "function verifyToken(token) { return true; }",
    "function validateToken(token) { return true; }",
    "function verifyUserToken(token) { return true; }",
    "const isValid = nativeAuth.verify(token);",
    "const isValid = auth.verify(token);"
  ];

  for (const snippet of cases) {
    const decision = await router.route([snippet], true);
    assert(decision.selectedCheckpointIds.includes("SEC-SESSION-001"), `Session selected for wrapper: ${snippet}`);
  }
}

// ── Test 28: Session/JWT NOT selected for generic token or verify usage ──
console.log("\n── Test 28: Session/JWT NOT selected for generic token or verify usage ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  
  // Generic token string
  const d1 = await router.route(["const stripeToken = 'tok_12345';"], true);
  assert(!d1.selectedCheckpointIds.includes("SEC-SESSION-001"), "Session NOT selected for generic token string");
  
  // Generic verification method
  const d2 = await router.route(["function verifyEmail(email) { return db.emails.check(email); }"], true);
  assert(!d2.selectedCheckpointIds.includes("SEC-SESSION-001"), "Session NOT selected for generic verify method");
  
  // Authentication login
  const d3 = await router.route(["const user = auth.login({ username, password });"], true);
  assert(d3.selectedCheckpointIds.includes("SEC-AUTH-001"), "SEC-AUTH-001 selected for auth.login");
  assert(!d3.selectedCheckpointIds.includes("SEC-SESSION-001"), "Session NOT selected for auth.login");
}

// ── Test 29: AuthZ selected for high-confidence payment logic ──
console.log("\n── Test 29: AuthZ selected for high-confidence payment logic ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const positiveCases = [
    "export const processPayment = async (amount: number, card: string) => { return await paymentGateway.charge(amount, card); };",
    "function processPayment(data) { return true; }",
    "paymentGateway.charge(amount, card);"
  ];

  for (const snippet of positiveCases) {
    const decision = await router.route([snippet], true);
    assert(decision.selectedCheckpointIds.includes("SEC-AUTHZ-001"), `AuthZ selected for payment wrapper: ${snippet}`);
  }
}

// ── Test 30: AuthZ NOT selected for generic payment/card terms ──
console.log("\n── Test 30: AuthZ NOT selected for generic payment/card terms ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  
  const negativeCases = [
    "import { Card } from 'ui-components';\nexport const MyCard = () => <Card>Hello</Card>;",
    "const paymentMethod = 'credit_card';",
    "const payment = { amount: 10 };",
    "function chargeBattery() { return true; }"
  ];

  for (const snippet of negativeCases) {
    const decision = await router.route([snippet], true);
    assert(!pickedByRule(decision, "SEC-AUTHZ-001"), `AuthZ rule does not fire for generic snippet: ${snippet}`);
  }
}

// ─── Summary ────────────────────────────────────────────────────

console.log("\n═══════════════════════════════════════════════════");
// ── Test 25: One process for synced, uploaded and pasted code ──
console.log("\n── Test 25: Same routing for sync, upload and paste ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const flask = [
    "import sqlite3",
    "from flask import Flask, request",
    "app = Flask(__name__)",
    "@app.route(\"/user\")",
    "def get_user():",
    "    user_id = request.args.get(\"id\", \"\")",
    "    conn = sqlite3.connect(\"users.db\")",
    "    return conn.execute(f\"SELECT * FROM users WHERE id = '{user_id}'\").fetchall()",
  ].join("\n");
  const pasted = await router.routeFiles([{ path: "snippet.py", content: flask }]);
  for (const id of ["SEC-AUTH-001", "SEC-AUTHZ-001", "SEC-INPUT-001"]) {
    assert(pasted.selectedCheckpointIds.includes(id), `Pasted Flask route selects ${id}`);
  }
  // An uploaded file keeps its name, so file-name rules apply exactly as for a synced file.
  const uploaded = await router.routeFiles([{ path: "app/auth/login.py", content: "print('hi')" }]);
  const synced = await router.routeFiles([{ path: "app/auth/login.py", content: "print('hi')" }]);
  assert(JSON.stringify(uploaded) === JSON.stringify(synced), "Same file, same decision");
  assert(uploaded.selectedCheckpointIds.includes("SEC-AUTH-001"), "File name 'auth/login' selects Authentication");
  // Pasted HTML is named snippet.html: the template rule applies as for a synced .html file.
  const html = await router.routeFiles([{ path: "snippet.html", content: "<div>{{ name }}</div>" }]);
  assert(html.selectedCheckpointIds.includes("SEC-XSS-001"), "Pasted HTML selects XSS like a synced .html file");
}

// ── Test 26: Python comments are stripped for .py files only ──
console.log("\n── Test 26: Comment stripping follows the file's language ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const py = await router.routeFiles([{ path: "snippet.py", content: "# jwt.decode(token) would go here\nx = 1" }]);
  assert(!py.explanation.some(e => e.startsWith("Rule ")), "A Python comment matches no rule");
  const js = await router.routeFiles([{ path: "snippet.js", content: "class A {\n  #token = jwt.decode(t);\n}" }]);
  assert(js.selectedCheckpointIds.includes("SEC-SESSION-001"), "A JavaScript #private field is code, not a comment");
}

console.log(`  Results: ${passed} passed, ${failed} failed`);
console.log("═══════════════════════════════════════════════════\n");

if (failed > 0) {
  process.exit(1);
}
