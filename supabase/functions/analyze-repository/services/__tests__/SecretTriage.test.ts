import { assert, assertEquals } from "https://deno.land/std@0.200.0/testing/asserts.ts";
import { PatternRegistry } from "../PatternRegistry.ts";
import { PlaceholderRegistry } from "../PlaceholderRegistry.ts";
import { SensitiveDataDetector } from "../SensitiveDataDetector.ts";
import { SensitiveDataSanitizer } from "../SensitiveDataSanitizer.ts";
import { fakeSecretReason } from "../SecretTriage.ts";
import { ContextPackage } from "../types.ts";

// Real-looking keys are built from parts so this file holds no key-shaped literal.
const REAL_STRIPE = "sk_" + "live_" + "Q7hT2mXp9LkR4vB8nW3cJ6dZ";
const REAL_GITHUB = "ghp" + "_" + "Rk3Vq8XwT1mZp6LsN9bH2cY4dF7gJ0aQe5Ui";
const REAL_AWS_ID = "AKIA" + "Q3RZ7XK2M9PL4TVW";
const REAL_DB = "postgres://app:" + "Vt8kQ2xPz7mR" + "@db.prod-cluster.internal:5432/app";

function scan(path: string, content: string) {
  const context: ContextPackage = {
    repository: "owner/repo",
    prNumber: 0,
    commitSha: "s",
    changedFiles: [{ path, content, deleted: false }],
    fullRepositoryFiles: [],
    dependencies: [],
    missingDependencies: [],
    metadata: { totalFiles: 1, totalChars: content.length, truncated: false },
  };
  const detection = new SensitiveDataDetector(new PatternRegistry()).detect(context);
  const sanitized = new SensitiveDataSanitizer(new PlaceholderRegistry()).sanitize(detection);
  return { findings: detection.secretDetectionReport.findings, redacted: sanitized.changedFiles[0].content ?? "" };
}

function reason(patternId: string, lineText: string, matchedValue: string, nextLine?: string) {
  return fakeSecretReason({ patternId, matchedValue, lineText, startIndex: lineText.indexOf(matchedValue), nextLine });
}

Deno.test("SecretTriage - made-up values are found and redacted but not reported", () => {
  const cases: [string, string][] = [
    ["src/config.ts", "const key = 'sk_live_" + "TEST_SECRET_KEY_ONLY_1';"],
    ["src/config.ts", "const API_KEY = 'your_api_key_here_please';"],
    ["README.md", "STRIPE_KEY=sk_live_" + "abcdef1234567890abcdef"],
    ["docs/setup.md", "DATABASE_URL=postgres://postgres:postgres@localhost:5432/app"],
    ["src/api.ts", "headers: { Authorization: 'Bearer expired-token' }"],
  ];
  for (const [path, content] of cases) {
    const { findings, redacted } = scan(path, content);
    assert(findings.length > 0, `should still be detected: ${content}`);
    assert(findings.every((f) => f.notReported), `should not be reported: ${content}`);
    assert(redacted.includes("<REDACTED_"), `should still be redacted: ${content}`);
  }
});

Deno.test("SecretTriage - real-looking keys are reported, even in test folders", () => {
  const cases: [string, string][] = [
    ["src/config.ts", `const key = '${REAL_STRIPE}';`],
    ["tests/fixtures/config.test.ts", `const key = '${REAL_STRIPE}';`],
    ["__tests__/github.test.ts", `const token = '${REAL_GITHUB}';`],
    ["test/aws.ts", `const id = '${REAL_AWS_ID}';`],
    ["src/db.ts", `const url = '${REAL_DB}';`],
  ];
  for (const [path, content] of cases) {
    const { findings, redacted } = scan(path, content);
    assert(findings.length > 0, `should be detected: ${path}`);
    assert(findings.some((f) => !f.notReported), `should be reported: ${path} (${findings.map((f) => f.notReported).join(", ")})`);
    assert(!redacted.includes(content.split("'")[1]), `should be redacted: ${path}`);
  }
});

Deno.test("SecretTriage - a made-up value gets an _EXAMPLE placeholder so the AI skips it too", () => {
  const { redacted } = scan("docs/setup.md", "DATABASE_URL=postgres://app:hunter2@localhost:5432/app");
  assert(redacted.includes("_EXAMPLE>"), redacted);
});

Deno.test("SecretTriage - reasons for made-up values", () => {
  assertEquals(reason("stripe-secret-key", "k = 'sk_live_FAKE00key0value0x'", "sk_live_FAKE00key0value0x"), 'contains "fake"');
  assertEquals(reason("generic-api-key", "x = '${API_KEY_FROM_ENV}'", "${API_KEY_FROM_ENV}"), "template or shortened value");
  assertEquals(reason("generic-api-key", "access_token: 'old-access-token-1111'", "old-access-token-1111"), "words, not a key");
  assertEquals(reason("env-bearer-token", "// used as a Bearer token.", "Bearer token."), "words, not a key");
  assertEquals(reason("env-bearer-token", 'description: "Detects Bearer authorization tokens."', "Bearer authorization"), "words, not a key");
  assertEquals(reason("rsa-private-key", "const re = /-----BEGIN RSA PRIVATE KEY-----/g;", "-----BEGIN RSA PRIVATE KEY-----"), "part of a search pattern, not a value");
  assertEquals(reason("rsa-private-key", '"-----BEGIN RSA PRIVATE KEY-----"', "-----BEGIN RSA PRIVATE KEY-----"), "key header with no key");
  assertEquals(
    reason("aws-secret-access-key", "readFileSync('src/components/auth/AccountSwitcherModal.tsx')", "src/components/auth/AccountSwitcherModal"),
    "file path, not a key",
  );
  assertEquals(reason("generic-db-uri-password", "# DATABASE_URL=postgres://user:password@db.internal/app", "postgres://user:password@db.internal"), "default password in a comment");
});

Deno.test("SecretTriage - real-looking values get no reason", () => {
  const pem = "MIIEowIBAAKCAQEA3Tz2mGQ7pXn8Lk4vR9sWb1Jc6Hq0Yd5Fe7Ug2Ai8Ko3Mp";
  assertEquals(reason("rsa-private-key", "-----BEGIN RSA PRIVATE KEY-----", "-----BEGIN RSA PRIVATE KEY-----", pem), null);
  assertEquals(reason("github-pat", `t = '${REAL_GITHUB}'`, REAL_GITHUB), null);
  assertEquals(reason("generic-api-key", "api_key = 'Zk82LqP0xV7mTr3NcW5b'", "Zk82LqP0xV7mTr3NcW5b"), null);
  // A real AWS secret can contain slashes; random parts are not plain words
  const awsSecret = "kQ7/x9Lm2Rp+Vt4Wz8" + "Nc1Hb6Jd3Fg5Ys0Ae7Uo2I";
  assertEquals(reason("aws-secret-access-key", `secret = '${awsSecret}'`, awsSecret), null);
  // A short all-letter token in mixed case is not treated as words when it is long
  assertEquals(reason("env-bearer-token", "Bearer QzXwVbNmKjHgFdSaPoIuYtRe", "Bearer QzXwVbNmKjHgFdSaPoIuYtRe"), null);
});
