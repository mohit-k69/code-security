import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { handleRequest } from "../index.ts";

Deno.test("analyze-snippet - Empty input: nothing to check", async () => {
  Deno.env.set('NODE_ENV', 'test');
  
  const req = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: {
      "Authorization": "Bearer test-token",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ files: [] })
  });

  const res = await handleRequest(req);
  assertEquals(res.status, 200);
  
  const body = await res.json();
  assertEquals(body.report.verdict, "PASS");
  assertEquals(body.report.limits.nothingToCheck, "no_code");
  assertEquals(body.report.repository.name, "paste_snippet");
});

Deno.test("analyze-snippet - A file with no code in it: nothing to check", async () => {
  Deno.env.set('NODE_ENV', 'test');
  
  const req = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: {
      "Authorization": "Bearer test-token",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      files: [{ name: "secret.key", content: "some secret" }]
    })
  });

  const res = await handleRequest(req);
  assertEquals(res.status, 200);
  
  const body = await res.json();
  assertEquals(body.report.verdict, "PASS");
  assertEquals(body.report.limits.nothingToCheck, "no_code");
});

Deno.test("analyze-snippet - Code in a language the checks can't read: NOT_VERIFIED, and says so", async () => {
  Deno.env.set('NODE_ENV', 'test');
  const req = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: { "Authorization": "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ reviewType: "upload", files: [{ name: "app/Main.kt", content: "fun main() {}" }] })
  });
  const res = await handleRequest(req);
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.report.verdict, "NOT_VERIFIED");
  assertEquals(body.report.limits.unreadFiles.count, 1);
  assertEquals(body.report.limits.unreadFiles.types, [".kt"]);
});

Deno.test("analyze-snippet - Missing OPENROUTER_API_KEY returns HTTP 500 error", async () => {
  Deno.env.set('NODE_ENV', 'test');
  Deno.env.delete('OPENROUTER_API_KEY');
  
  const req = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: {
      "Authorization": "Bearer test-token",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      files: [{ name: "app.ts", content: "console.log('hello');" }]
    })
  });

  const res = await handleRequest(req);
  assertEquals(res.status, 500);
  
  const body = await res.json();
  assertEquals(body.error, "Missing OPENROUTER_API_KEY");
});

Deno.test("analyze-snippet - Comments only: nothing to check, no AI call", async () => {
  Deno.env.set('NODE_ENV', 'test');
  Deno.env.set('OPENROUTER_API_KEY', 'test-key');
  Deno.env.set('LLM_MODEL', 'test-model');
  
  const req = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: {
      "Authorization": "Bearer test-token",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      files: [{ name: "app.ts", content: "// TODO: say hello" }]
    })
  });

  const res = await handleRequest(req);
  assertEquals(res.status, 200);
  
  const body = await res.json();
  assertEquals(body.report.verdict, "PASS");
  assertEquals(body.report.totalFindings, 0);
});

Deno.test("analyze-snippet - Secret-containing input returns FAIL via deterministic secret scanning", async () => {
  Deno.env.set('NODE_ENV', 'test');
  Deno.env.set('OPENROUTER_API_KEY', 'test-key');
  Deno.env.set('LLM_MODEL', 'test-model');
  
  const req = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: {
      "Authorization": "Bearer test-token",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      // A real-looking key (AWS's documented ...EXAMPLE key is made up, so it is not reported).
      // Built from parts so the repository holds no key-shaped literal.
      files: [{ name: "auth.ts", content: `const AWS_KEY = '${["AKIA", "R7QZN2XW", "K5PLM8TD"].join("")}';` }]
    })
  });

  const res = await handleRequest(req);
  assertEquals(res.status, 200);
  
  const body = await res.json();
  assertEquals(body.report.verdict, "FAIL");
  assertEquals(body.report.findings.critical.length > 0, true);
});

Deno.test("analyze-snippet - Missing STANDARD_MODEL falls back to LLM_MODEL", async () => {
  Deno.env.set('NODE_ENV', 'test');
  Deno.env.set('OPENROUTER_API_KEY', 'test-key');
  Deno.env.delete('STANDARD_MODEL');
  Deno.env.delete('MAJOR_MODEL');
  Deno.env.delete('LLM_MODEL');
  
  const req1 = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: { "Authorization": "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ files: [{ name: "test.js", content: "// const a = 1;" }] })
  });
  
  const res1 = await handleRequest(req1);
  const err1 = await res1.json();
  assertEquals(res1.status, 500);
  assertEquals(err1.error, 'Missing LLM_MODEL or STANDARD_MODEL configuration');

  Deno.env.set('LLM_MODEL', 'fallback-llm-model');
  const req2 = new Request("http://localhost/analyze-snippet", {
    method: "POST",
    headers: { "Authorization": "Bearer test-token", "Content-Type": "application/json" },
    body: JSON.stringify({ files: [{ name: "test.js", content: "// const a = 1;" }] })
  });
  
  const res2 = await handleRequest(req2);
  const body2 = await res2.json();
  
  // It should successfully bypass the model configuration check and fall back to LLM_MODEL.
  // Because it uses 'test-key' as OPENROUTER_API_KEY, the OpenRouterProvider would throw an HTTP 500 when it actually tries to fetch models.
  // However, the test.js content doesn't trigger any checkpoints, so no LLM calls are made, and it successfully returns 200 PASS!
  // This proves that we bypassed the model configuration block successfully using the fallback model!
  assertEquals(res2.status, 200);
  assertEquals(body2.report.verdict, "PASS");
  assertEquals(body2.report.coverage.executedCheckpoints, 0);
});

