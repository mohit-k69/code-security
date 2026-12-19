// ─── CheckpointRouter Unit Tests ────────────────────────────────
// Verifies deterministic routing, fallback behavior,
// multi-match union, and data-driven configurability.

import { CheckpointRouter } from "../CheckpointRouter.ts";
import type { RoutingRule } from "../types.ts";
import type { ILLMProvider, ProviderResponse } from "../../providers/ILLMProvider.ts";

// ─── Mock ILLMProvider for Tier-2 Classifier ────────────────────
const mockProvider: ILLMProvider = {
  name: "mock_provider",
  async generateContent(systemPrompt: string, userPrompt: string): Promise<ProviderResponse> {
    if (userPrompt.includes("tier2_file")) {
      return { text: JSON.stringify({ checkpoints: ["SEC-FILE-001"] }) };
    }
    if (userPrompt.includes("tier2_bare_array_full")) {
      return { text: JSON.stringify(["SEC-AUTHZ-001"]) };
    }
    if (userPrompt.includes("tier2_bare_array_empty")) {
      return { text: JSON.stringify([]) };
    }
    if (userPrompt.includes("tier2_empty")) {
      return { text: JSON.stringify({ checkpoints: [] }) };
    }
    if (userPrompt.includes("tier2_invalid")) {
      return { text: JSON.stringify({ checkpoints: ["SEC-INVALID-999", "SEC-FILE-001"] }) };
    }
    if (userPrompt.includes("tier2_malformed")) {
      return { text: "this is not json" };
    }
    if (userPrompt.includes("tier2_timeout")) {
      await new Promise(resolve => setTimeout(resolve, 3500)); // Will trigger the 3s timeout
      return { text: JSON.stringify({ checkpoints: ["SEC-FILE-001"] }) };
    }
    if (userPrompt.includes("tier2_fail")) {
      throw new Error("Provider failure");
    }
    return { text: JSON.stringify({ checkpoints: [] }) };
  }
};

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

// ── Test 7: Empty pull request → fail open ──────────────────────
console.log("\n── Test 7: Empty pull request → fail open ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route([]);
  assert(decision.isFallback, "Fallback triggered for empty PR");
  assert(decision.selectedCheckpointIds.length === ALL_IDS.length, "All checkpoints selected");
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
  assert(!d4.selectedCheckpointIds.includes("SEC-XSS-001"), "XSS NOT selected for generic res.send(\"hello\")");
}

// ── Test 18: Paste Code with helmet() / CORS / TLS ──
console.log("\n── Test 18: Paste Code with config ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.use(helmet()); app.use(cors());"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-CONFIG-001"), "Config selected");
}

// ── Test 19: Plain /health snippet selects no specialized checkpoints ──
console.log("\n── Test 19: Plain /health snippet (empty fallback) ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.get('/health', (req, res) => res.json({status: 'ok'})); app.listen(3000);"], true);
  assert(decision.isFallback, "Is fallback");
  assert(decision.selectedCheckpointIds.length === 0, "No checkpoints selected");
}

// ── Test 20: Implicit AuthZ: userService.deleteUser ──
console.log("\n── Test 20: Implicit AuthZ routing ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["userService.deleteUser(userId)"], true);
  assert(decision.selectedCheckpointIds.includes("SEC-AUTHZ-001"), "AuthZ selected for deleteUser");
}

// ── Test 21: Generic Express route alone does not trigger AuthZ ──
console.log("\n── Test 21: Generic route without keywords ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["app.get('/dashboard', (req, res) => res.json({}));"], true);
  assert(decision.isFallback, "Is fallback");
  assert(decision.selectedCheckpointIds.length === 0, "No specialized checkpoints selected for generic route");
}

// ── Test 22: Comments with security keywords do not trigger routing ──
console.log("\n── Test 22: Comments do not trigger routing ──");
{
  const router = new CheckpointRouter(ALL_IDS);
  const decision = await router.route(["// Need to add authorization and jwt and deleteuser here\napp.get('/health', (req, res) => res.send('ok'));"], true);
  assert(decision.isFallback, "Is fallback");
  assert(decision.selectedCheckpointIds.length === 0, "No specialized checkpoints selected for comments");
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


// ── Test 24: Tier-2 Integration (Policy D) ───────────────────────
console.log("\\n── Test 24: Tier-2 Integration (Policy D) ──");
{
  const router = new CheckpointRouter(ALL_IDS, undefined, mockProvider);
  
  // no Tier-1 match → Tier-2 selects SEC-FILE-001
  const d1 = await router.route(["tier2_file"], true);
  assert(d1.selectedCheckpointIds.includes("SEC-FILE-001"), "Tier-2 selects SEC-FILE-001");
  assert(d1.explanation.some(e => e.includes("Tier-2 Semantic Classifier identified")), "Explanation mentions Tier-2");

  // no Tier-1 match → Tier-2 returns [] → no checkpoints
  const d2 = await router.route(["tier2_empty"], true);
  assert(d2.selectedCheckpointIds.length === 0, "Tier-2 returns empty set");
  assert(d2.isFallback === true, "Fallback true on empty result");

  // bare array full
  const d_bare_full = await router.route(["tier2_bare_array_full"], true);
  assert(d_bare_full.selectedCheckpointIds.includes("SEC-AUTHZ-001"), "Bare array full works");

  // bare array empty
  const d_bare_empty = await router.route(["tier2_bare_array_empty"], true);
  assert(d_bare_empty.selectedCheckpointIds.length === 0, "Bare array empty works");

  // invalid Tier-2 checkpoint IDs are rejected
  const d3 = await router.route(["tier2_invalid"], true);
  assert(d3.selectedCheckpointIds.includes("SEC-FILE-001"), "Valid ID accepted");
  assert(!d3.selectedCheckpointIds.includes("SEC-INVALID-999"), "Invalid ID rejected");
  assert(d3.selectedCheckpointIds.length === 1, "Only valid ID kept");

  // malformed output → []
  const d4 = await router.route(["tier2_malformed"], true);
  assert(d4.selectedCheckpointIds.length === 0, "Malformed JSON returns empty set");

  // provider failure → []
  const d5 = await router.route(["tier2_fail"], true);
  assert(d5.selectedCheckpointIds.length === 0, "Provider failure returns empty set");

  // timeout → []
  const d6 = await router.route(["tier2_timeout"], true);
  assert(d6.selectedCheckpointIds.length === 0, "Timeout returns empty set safely");

  // Tier-1 match → Tier-2 is not called (we use 'exec' which matches Tier 1)
  const d7 = await router.route(["exec('tier2_file')"], true); // has tier2_file string but also exec
  assert(d7.selectedCheckpointIds.includes("SEC-INPUT-001"), "Tier-1 matched");
  assert(!d7.selectedCheckpointIds.includes("SEC-FILE-001"), "Tier-2 not called");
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
    assert(!decision.selectedCheckpointIds.includes("SEC-AUTHZ-001"), `AuthZ NOT selected for generic snippet: ${snippet}`);
  }
}

// ─── Summary ────────────────────────────────────────────────────

console.log("\n═══════════════════════════════════════════════════");
console.log(`  Results: ${passed} passed, ${failed} failed`);
console.log("═══════════════════════════════════════════════════\n");

if (failed > 0) {
  process.exit(1);
}
