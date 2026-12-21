import { assertEquals } from "https://deno.land/std@0.220.0/assert/mod.ts";
import { numberLines, stripLineNumbers, snapLine, findFile } from "../LineNumbers.ts";
import { CheckpointRunner } from "../CheckpointRunner.ts";

const file = [
  "const express = require('express');",     // 1
  "const jwt = require('jsonwebtoken');",    // 2
  "",                                         // 3
  "function auth(req) {",                     // 4
  "  const token = req.headers.authorization;", // 5
  "  const payload = jwt.decode(token);",     // 6
  "  return payload;",                        // 7
  "}",                                        // 8
].join("\n");

Deno.test("numberLines shows each line with its number", () => {
  assertEquals(numberLines("a\nb"), "1| a\n2| b");
});

Deno.test("stripLineNumbers removes copied prefixes only when every line has one", () => {
  assertEquals(stripLineNumbers("6|   const payload = jwt.decode(token);"), "  const payload = jwt.decode(token);");
  assertEquals(stripLineNumbers("5| a\n6| b"), "a\nb");
  assertEquals(stripLineNumbers("const x = 1|2;\nfoo();"), "const x = 1|2;\nfoo();");
});

Deno.test("snapLine keeps a line that holds the quoted code", () => {
  assertEquals(snapLine(file, 6, "const payload = jwt.decode(token);"), 6);
  // a multi-line snippet: line 5 is inside it, so it stays
  assertEquals(snapLine(file, 5, "const token = req.headers.authorization;\nconst payload = jwt.decode(token);"), 5);
});

Deno.test("snapLine moves an off-by-one line to the quoted code", () => {
  assertEquals(snapLine(file, 7, "const payload = jwt.decode(token);"), 6);
  assertEquals(snapLine(file, 3, "jwt.decode(token)"), 6);
});

Deno.test("snapLine leaves the line alone when the code is not in the file or too short to tell", () => {
  assertEquals(snapLine(file, 4, "db.query(sql)"), 4);
  assertEquals(snapLine(file, 4, "}"), 4);
  assertEquals(snapLine(undefined, 4, "jwt.decode(token)"), 4);
});

Deno.test("findFile matches ./ and folder prefixes", () => {
  const files = [{ path: "src/auth.js", content: "x" }];
  assertEquals(findFile(files, "./src/auth.js")?.path, "src/auth.js");
  assertEquals(findFile(files, "auth.js")?.path, "src/auth.js");
  assertEquals(findFile(files, "other.js"), undefined);
});

Deno.test("CheckpointRunner sends numbered lines and corrects an off-by-one line from the model", async () => {
  let sentPrompt = "";
  const reply = {
    verdict: "FAIL", applicability: "APPLICABLE", confidence: 0.9, summary: "s",
    findings: [{
      criterionId: "C1", vulnerabilityClass: "JWT_SECURITY", cwes: ["CWE-347"],
      primaryLocation: { file: "auth.js", line: 7 }, title: "t", severity: "critical",
      description: "Token signature is never verified because jwt.decode is used.", suggestion: "Use jwt.verify.",
      evidence: [{ file: "auth.js", line: 7, snippet: "6|   const payload = jwt.decode(token);", explanation: "e" }],
    }],
  };
  const provider: any = {
    name: "fake",
    generateContent: (_s: string, user: string) => { sentPrompt = user; return Promise.resolve({ text: JSON.stringify(reply) }); },
  };
  const spec: any = { id: "SEC-SESSION-001", name: "Session", version: "1", category: "security", description: "d", criteria: [{ id: "C1", name: "n", description: "d" }], promptInstruction: "" };
  const pkg: any = { repository: "u/paste_snippet", prNumber: 0, commitSha: "local", changedFiles: [{ path: "auth.js", content: file, deleted: false }], dependencies: [], metadata: {} };
  const result = await new CheckpointRunner(provider).run(pkg, "framework", spec);
  assertEquals(sentPrompt.includes("6|   const payload = jwt.decode(token);"), true);
  assertEquals(result.status, "completed");
  assertEquals(result.findings[0]?.primaryLocation.line, 6);
  assertEquals(result.findings[0]?.evidence[0].line, 6);
  assertEquals(result.findings[0]?.evidence[0].snippet, "  const payload = jwt.decode(token);");
});
