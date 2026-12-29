import { assert, assertEquals } from "https://deno.land/std@0.200.0/testing/asserts.ts";
import { PatternRegistry } from "../PatternRegistry.ts";
import { PlaceholderRegistry } from "../PlaceholderRegistry.ts";
import { SensitiveDataDetector } from "../SensitiveDataDetector.ts";
import { SensitiveDataSanitizer } from "../SensitiveDataSanitizer.ts";
import { SanitizationValidator } from "../SanitizationValidator.ts";
import { ContextPackage } from "../types.ts";

// Keys are generated at run time from a fixed seed, so this file holds no key-shaped literal
// (GitHub push protection blocks those) and every run tests the same values.
let seed = 20261229;
function rand(alphabet: string, n: number): string {
  let out = "";
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    out += alphabet[(seed >>> 12) % alphabet.length]; // high bits: the low ones of this generator repeat
  }
  return out;
}
const AN = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
const HEX = "0123456789abcdef";
const URL64 = AN + "-_";
const B64 = AN + "+/";
const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const jwt = (payload: object) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url(payload)}.${rand(URL64, 43)}`;

function pkg(files: { path: string; content: string }[]): ContextPackage {
  return {
    repository: "owner/repo",
    prNumber: 0,
    commitSha: "s",
    changedFiles: files.map((f) => ({ ...f, deleted: false })),
    fullRepositoryFiles: [],
    dependencies: [],
    missingDependencies: [],
    metadata: { totalFiles: files.length, totalChars: 0, truncated: false },
  };
}

function scan(path: string, content: string) {
  const context = pkg([{ path, content }]);
  const detection = new SensitiveDataDetector(new PatternRegistry()).detect(context);
  const sanitized = new SensitiveDataSanitizer(new PlaceholderRegistry()).sanitize(detection);
  // The same check the scan runs: nothing the detector knows is left after redaction.
  new SanitizationValidator(new SensitiveDataDetector(new PatternRegistry())).validate(context, sanitized);
  const findings = detection.secretDetectionReport.findings;
  return {
    findings,
    reported: findings.filter((f) => !f.notReported && !f.partOf),
    redacted: sanitized.changedFiles[0].content ?? "",
  };
}

// [what, file, line, the secret in it, pattern id, name, owner]
const FIRST_GROUP: [string, string, string, string, string, string, string | undefined][] = (() => {
  const openai = "sk-" + "proj-" + rand(URL64, 74);
  const anthropic = "sk-" + "ant-api03-" + rand(URL64, 93) + "AA";
  const openrouter = "sk-" + "or-v1-" + rand(HEX, 64);
  const gemini = "AI" + "za" + rand(URL64, 35);
  const groq = "gs" + "k_" + rand(AN, 52);
  const hf = "h" + "f_" + rand(AN, 34);
  const replicate = "r" + "8_" + rand(AN, 37);
  const serviceRole = jwt({ iss: "supabase", ref: "qwhkzpbrtlmvxnyd", role: "service_role", exp: 2000000000 });
  const sbp = "sb" + "p_" + rand(HEX, 40);
  const sbSecret = "sb_" + "secret_" + rand(URL64, 31);
  const rk = "rk" + "_live_" + rand(AN, 24);
  const whsec = "wh" + "sec_" + rand(AN, 32);
  const finePat = "github" + "_pat_" + rand(AN, 22) + "_" + rand(AN, 59);
  const ghs = "gh" + "s_" + rand(AN, 36);
  const mongo = "mongodb+srv://app:" + rand(AN, 16) + "@cluster0.ab1cd.mongodb.net/app";
  const rediss = "rediss://default:" + rand(AN, 24) + "@eu1-cache.upstash.io:6379";
  const alchemy = "postgresql+psycopg2://app:" + rand(AN, 16) + "@db.prod-cluster.com/app";
  const password = "Hk" + rand(AN, 8) + "!";
  const jwtSecret = rand(AN, 32);
  const clientSecret = rand(AN, 32);
  return [
    ["OpenAI key in a plain variable", "src/ai.ts", `const client = "${openai}";`, openai, "openai-api-key", "OpenAI API key", "OpenAI"],
    ["Anthropic key", "app.py", `client = Anthropic(api_key="${anthropic}")`, anthropic, "anthropic-api-key", "Anthropic (Claude) API key", "Anthropic"],
    ["OpenRouter key", "src/ai.ts", `const k = "${openrouter}";`, openrouter, "openrouter-api-key", "OpenRouter API key", "OpenRouter"],
    ["Gemini key", "src/ai.ts", `const GEMINI_API_KEY = "${gemini}";`, gemini, "google-api-key", "Google Gemini API key", "Google AI Studio"],
    ["Groq key", "src/ai.ts", `const k = "${groq}";`, groq, "groq-api-key", "Groq API key", "Groq"],
    ["Hugging Face token", "app.py", `token = "${hf}"`, hf, "huggingface-token", "Hugging Face access token", "Hugging Face"],
    ["Replicate token", "src/ai.ts", `const k = "${replicate}";`, replicate, "replicate-api-token", "Replicate API token", "Replicate"],
    ["Supabase service_role key", "src/db.ts", `createClient(url, "${serviceRole}")`, serviceRole, "supabase-service-role-key", "Supabase service_role key", "Supabase"],
    ["Supabase personal token", "deploy.sh", `TOKEN="${sbp}"`, sbp, "supabase-token", "Supabase personal access token", "Supabase"],
    ["Supabase secret key", "src/db.ts", `const k = "${sbSecret}";`, sbSecret, "supabase-token", "Supabase secret key", "Supabase"],
    ["Stripe restricted key", "src/pay.ts", `const k = "${rk}";`, rk, "stripe-secret-key", "Stripe live restricted key", "Stripe"],
    ["Stripe webhook secret", "src/pay.ts", `const STRIPE_WEBHOOK_SECRET = "${whsec}";`, whsec, "webhook-signing-secret", "Stripe webhook signing secret", "Stripe"],
    ["GitHub fine-grained token", "ci.ts", `const t = "${finePat}";`, finePat, "github-token", "GitHub fine-grained personal access token", "GitHub"],
    ["GitHub app token", "ci.ts", `const t = "${ghs}";`, ghs, "github-token", "GitHub App installation token", "GitHub"],
    ["MongoDB Atlas address", "src/db.ts", `const url = "${mongo}";`, mongo, "generic-db-uri-password", "MongoDB database password", "MongoDB Atlas"],
    ["Upstash Redis address", "src/cache.ts", `const url = "${rediss}";`, rediss, "generic-db-uri-password", "Redis password", "Upstash"],
    ["SQLAlchemy address", "db.py", `URL = "${alchemy}"`, alchemy, "generic-db-uri-password", "PostgreSQL database password", undefined],
    ["password in code", "src/config.ts", `const ADMIN_PASSWORD = "${password}";`, password, "hardcoded-password", "admin password", undefined],
    ["JWT secret in code", "src/auth.ts", `const JWT_SECRET = "${jwtSecret}";`, jwtSecret, "hardcoded-secret", "JWT signing secret", undefined],
    ["client secret in code", "src/auth.ts", `const clientSecret = "${clientSecret}";`, clientSecret, "hardcoded-secret", "OAuth client secret", undefined],
  ];
})();

Deno.test("Secret detector - each new kind is found, named with its owner, and hidden", () => {
  for (const [what, path, line, secret, patternId, name, owner] of FIRST_GROUP) {
    const { reported, redacted } = scan(path, line);
    assertEquals(reported.length, 1, `${what}: reported once`);
    assertEquals(reported[0].patternId, patternId, `${what}: pattern`);
    assertEquals(reported[0].identity?.name, name, `${what}: name`);
    assertEquals(reported[0].identity?.owner, owner, `${what}: owner`);
    assert(!redacted.includes(secret), `${what}: value hidden`);
    assert(/<REDACTED_[A-Z_]+>/.test(redacted), `${what}: placeholder in its place`);
  }
});

Deno.test("Secret detector - the report knows the variable and the last 4 characters of long keys only", () => {
  const key = "sk-" + "proj-" + rand(URL64, 74);
  const [f] = scan("src/ai.ts", `new OpenAI({ apiKey: "${key}" })`).reported;
  assertEquals(f.identity?.variable, "apiKey");
  assertEquals(f.identity?.ending, key.slice(-4));
  const password = "Hk" + rand(AN, 8) + "!";
  const [p] = scan("src/config.ts", `const password = "${password}";`).reported;
  assertEquals(p.identity?.ending, undefined, "never part of a password");
  const uri = "postgres://app:" + rand(AN, 16) + "@ep-cool-1.eu-central-1.aws.neon.tech/app";
  const [d] = scan("src/db.ts", `const url = "${uri}";`).reported;
  assertEquals(d.identity?.owner, "Neon");
  assertEquals(d.identity?.ending, undefined);
  assertEquals(d.identity?.detail, "host ep-cool-1.eu-central-1.aws.neon.tech");
});

Deno.test("Secret detector - every private key type is found, and a .pem body is hidden line by line", () => {
  for (const [type, name] of [["RSA ", "RSA private key"], ["EC ", "EC private key"], ["OPENSSH ", "SSH private key"], ["", "private key"]]) {
    const body = [rand(B64, 64), rand(B64, 64), rand(B64, 40)];
    const pem = [`-----BEGIN ${type}PRIVATE KEY-----`, ...body, `-----END ${type}PRIVATE KEY-----`].join("\n");
    const { reported, findings, redacted } = scan("server.key", pem);
    assertEquals(reported.length, 1, `${name}: reported once`);
    assertEquals(reported[0].identity?.name, name);
    assertEquals(findings.filter((f) => f.partOf === reported[0].id).length, 3, `${name}: body lines hidden with it`);
    for (const part of body) assert(!redacted.includes(part), `${name}: body hidden`);
    assert(redacted.endsWith(`-----END ${type}PRIVATE KEY-----`), "the END line stays");
  }
});

Deno.test("Secret detector - a service-account JSON key is hidden whole, header to END", () => {
  const body = rand(B64, 120);
  const line = `  "private_key": "-----BEGIN PRIVATE KEY-----\\n${body}\\n-----END PRIVATE KEY-----\\n",`;
  const { reported, redacted } = scan("service-account.json", line);
  assertEquals(reported.length, 1);
  assertEquals(reported[0].identity?.name, "Google service-account private key");
  assertEquals(reported[0].identity?.owner, "Google Cloud");
  assertEquals(redacted, `  "private_key": "<REDACTED_PRIVATE_KEY>",`);
});

Deno.test("Secret detector - public keys and published examples are not reported", () => {
  // Supabase's anon key is public: not even hidden.
  const anon = jwt({ iss: "supabase", ref: "qwhkzpbrtlmvxnyd", role: "anon" });
  assertEquals(scan("src/db.ts", `createClient(url, "${anon}")`).findings.length, 0);
  // The local development service_role key that Supabase publishes.
  const demo = jwt({ iss: "supabase-demo", role: "service_role", exp: 1983812996 });
  const local = scan("src/db.ts", `const k = "${demo}";`);
  assertEquals(local.reported.length, 0);
  assertEquals(local.findings[0].notReported, "Supabase's published local development key");
  // A Firebase web config key is public by design: hidden, marked public, not reported.
  const web = "AI" + "za" + rand(URL64, 35);
  const firebase = scan("src/firebase.ts", `const firebaseConfig = {\n  apiKey: "${web}",\n  authDomain: "app.firebaseapp.com",\n};`);
  assertEquals(firebase.reported.length, 0);
  assert(firebase.redacted.includes("<REDACTED_API_KEY_PUBLIC>"));
  // The same kind of key named for Gemini is a real secret.
  assertEquals(scan("src/ai.ts", `const firebaseApp = init();\nconst GEMINI_KEY = "${web}";`).reported.length, 1);
});

Deno.test("Secret detector - values after password/secret names that are not secrets stay as written", () => {
  const lines = [
    'const passwordRegex = "^(?=.*[A-Z])(?=.*\\\\d).{8,}$";',
    'const passwordHash = "hash_MatchingPassword123";',
    'const secretName = "prod-db-credentials-v2";',
    'const secretArn = "arn:aws:secretsmanager:us-east-1:123456789012:secret:app";',
    'const passwordResetUrl = "https://app.example.org/reset";',
    'const PASSWORD_FIELD = "userPassword";',
    'label: { password: "Passwort" }',
    'const hashed = "$2b$10$abcdefghijklmnopqrstuv";',
    'const password = process.env.DB_PASSWORD;',
    'const secret = "<REDACTED_SECRET>";',
  ];
  for (const line of lines) {
    const { findings, redacted } = scan("src/config.ts", line);
    assertEquals(findings.length, 0, line);
    assertEquals(redacted, line);
  }
});

Deno.test("Secret detector - a password compared in a login check is found", () => {
  const password = "Hk" + rand(AN, 8) + "!";
  const { reported } = scan("src/login.ts", `if (password === "${password}") return true;`);
  assertEquals(reported.length, 1);
  assertEquals(reported[0].patternId, "hardcoded-password");
});

Deno.test("Secret detector - .env values with a known shape are named by it, whatever the variable", () => {
  const whsec = "wh" + "sec_" + rand(AN, 32);
  const { reported } = scan(".env", `STRIPE_WEBHOOK=${whsec}`);
  assertEquals(reported.length, 1);
  assertEquals(reported[0].identity?.name, "Stripe webhook signing secret");
});

Deno.test("Secret detector - every pattern's category has its own placeholder", () => {
  const placeholders = new PlaceholderRegistry();
  for (const pattern of new PatternRegistry().getEnabledPatterns()) {
    assert(placeholders.getPlaceholder(pattern.category), `${pattern.id} (${pattern.category}) has a placeholder`);
  }
});

Deno.test("Secret detector - a key header inside a regex literal is not a key", () => {
  const { reported, redacted } = scan("src/scan.ts", "const re = /-----BEGIN RSA PRIVATE KEY-----/g;\nconst next = someFunctionWithALongName(argumentNumberOne);");
  assertEquals(reported.length, 0);
  assert(redacted.includes("someFunctionWithALongName"), "the next line is not taken for a key body");
});
