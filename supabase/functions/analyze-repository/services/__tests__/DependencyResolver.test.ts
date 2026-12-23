/**
 * Local imports a changed file pulls in, so the checks also see the helpers it uses.
 */
import { assert, assertEquals } from "https://deno.land/std@0.220.0/assert/mod.ts";
import { DependencyResolver } from "../DependencyResolver.ts";

const resolve = (content: string, path = "src/routes/users.ts") =>
  new DependencyResolver().resolveDependencies(content, path).sort();

Deno.test("Single-line imports, side-effect imports and require() are found", () => {
  const code = [
    "import { requireAuth } from '../middleware/auth';",
    "import db from \"../lib/db\";",
    "import * as schemas from './schemas';",
    "import './polyfills';",
    "const legacy = require('../legacy/session');",
    "import express from 'express';",
  ].join("\n");
  assertEquals(resolve(code), [
    "src/legacy/session",
    "src/lib/db",
    "src/middleware/auth",
    "src/routes/polyfills",
    "src/routes/schemas",
  ]);
});

Deno.test("An import list split over several lines is found", () => {
  const code = [
    "import {",
    "  requireAuth,",
    "  requireRole,",
    "  type Session,",
    "} from '../middleware/auth';",
    "import Default, {",
    "  helper as h,",
    "} from \"./helpers\";",
  ].join("\n");
  assertEquals(resolve(code), ["src/middleware/auth", "src/routes/helpers"]);
});

Deno.test("A package import before a local one does not hide the local one", () => {
  const code = "import {\n  Router,\n} from 'express';\nimport {\n  db,\n} from '../db';\n";
  assertEquals(resolve(code), ["src/db"]);
});

Deno.test("Text between statements is never read as an import", () => {
  // Nothing here is an import of './secret': the word "import" and the path are in separate statements.
  const code = "const note = 'import later';\nconsole.log(\"copied from './secret'\");\n";
  assertEquals(resolve(code), []);
});

Deno.test("Each dependency is listed once", () => {
  const code = "import { a } from './x';\nimport {\n  b,\n} from './x';\nconst c = require('./x');\n";
  assertEquals(resolve(code), ["src/routes/x"]);
});

Deno.test("Long runs of spaces or repeated imports stay fast", () => {
  // "import" followed by a few thousand spaces once took seconds, and the time grew with the cube of the run.
  const inputs = ["import" + " ".repeat(3000), "import" + " \n".repeat(50_000), "import a ".repeat(11_000), "import x\n".repeat(11_000)];
  for (const text of inputs) {
    const start = performance.now();
    assertEquals(resolve(text), []);
    const ms = performance.now() - start;
    assert(ms < 1500, `took ${Math.round(ms)} ms on ${JSON.stringify(text.slice(0, 12))}...`);
  }
  // Whitespace still separates the parts of a real import.
  assertEquals(resolve("import   {  a  }   from    './x';"), ["src/routes/x"]);
});
