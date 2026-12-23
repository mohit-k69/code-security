/**
 * Report accuracy: the report must describe the code it was given, not guess.
 *  1. Pasted code is named after its real language (snippet.py, not always snippet.js).
 *  2. The "what could happen" text is the scanner's own impact for that finding when it has
 *     one, and otherwise the stock text for the finding's own problem (nonce reuse is not
 *     "a guessable password-reset link").
 *  3. The scanner's impact survives the backend parser, the merge step and the report.
 */
import assert from 'assert';
import { detectPastedLanguage, pastedSnippetFileName, fenceLanguageForFile } from '../src/lib/pastedCodeLanguage';
import { getRealWorldScenario, getFindingCode, QUOTE_NOT_FOUND_NOTE } from '../src/lib/findingsGrouping';
import { buildIssues, buildSingleFixPrompt } from '../src/lib/reportSummary';
import { generateRemediationMarkdown } from '../src/components/workflows/SecurityReportPanel';
import { CheckpointRunner } from '../supabase/functions/analyze-repository/services/CheckpointRunner.ts';
import { FindingAggregator } from '../supabase/functions/analyze-repository/orchestrator/aggregator/FindingAggregator.ts';
import { ReportGenerator } from '../supabase/functions/analyze-repository/orchestrator/report/ReportGenerator.ts';
import { CryptographySpec } from '../supabase/functions/analyze-repository/prompts/specifications/CryptographySpec.ts';
import { preciseCwes, quoteInFile, codeExcerpt } from '../supabase/functions/analyze-repository/services/FindingText.ts';
import { parseImpactSummary, summaryInputs, buildImpactPrompt, writeImpactSummary, IMPACT_SUMMARY_SYSTEM } from '../supabase/functions/analyze-repository/services/ImpactSummary.ts';
import { checkReportText } from '../supabase/functions/analyze-repository/evals/ReportTextChecks.ts';
import { CryptographyEvalDataset } from '../supabase/functions/analyze-repository/evals/datasets/CryptographyEvalDataset.ts';

console.log('=== Report accuracy ===\n');

// ─────────────────────────────────────────────────────────────────────────────
// 1. Language of pasted code
// ─────────────────────────────────────────────────────────────────────────────
console.log('--- 1. Pasted code gets its real language ---');
{
  const samples: Array<[string, string, string]> = [
    ['python (vault service)', 'py', `import base64
import hashlib
from dataclasses import dataclass
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

class EnvelopeCipher:
    def __init__(self, master_keys: dict[int, bytes], active_key_version: int) -> None:
        self._keys = dict(master_keys)

    def _compute_nonce(self, tenant_id: str, purpose: str) -> bytes:
        material = f"{tenant_id}:{purpose}".encode("utf-8")
        return hashlib.sha256(material).digest()[:12]
`],
    ['python (flask route)', 'py', `@app.route("/user/<id>")
def get_user(id):
    if not id:
        return None
    row = db.execute("SELECT * FROM users WHERE id = " + id)
    return row
`],
    ['javascript (express)', 'js', `const express = require('express');
const app = express();
app.get('/user', (req, res) => {
  db.query("SELECT * FROM users WHERE id = " + req.query.id);
});
module.exports = app;
`],
    ['javascript (ESM)', 'js', `import express from 'express';
const app = express();
app.post('/login', async (req, res) => { console.log(req.body); });
`],
    ['typescript', 'ts', `import { Request, Response } from 'express';
interface User { id: string; role: string }
export const handler = (req: Request, res: Response): void => {
  const id: string = req.params.id;
};
`],
    ['go', 'go', `package main

import "fmt"

func main() {
    token := os.Getenv("TOKEN")
    if err != nil { return }
    fmt.Println(token)
}
`],
    ['java', 'java', `import java.sql.*;
public class UserDao {
    @Override
    public String find(String id) {
        System.out.println(id);
        return id;
    }
}
`],
    ['c#', 'cs', `using System;
namespace App {
    public class User { public string Name { get; set; } }
    class P { static void Main() { Console.WriteLine("x"); } }
}
`],
    ['php', 'php', `<?php
$id = $_GET['id'];
$result = $db->query("SELECT * FROM users WHERE id = $id");
echo $result;
`],
    ['ruby', 'rb', `require 'sinatra'

get '/user' do
  puts params[:id]
end

def find_user(id)
  User.find(id)
end
`],
    ['c', 'c', `#include <stdio.h>
#include <string.h>
int main(int argc, char **argv) {
    char buf[16];
    strcpy(buf, argv[1]);
    printf("%s", buf);
}
`],
    ['c++', 'cpp', `#include <iostream>
#include <string>
using namespace std;
int main() { std::string s; cin >> s; cout << s; }
`],
  ];
  for (const [label, ext, code] of samples) {
    const got = detectPastedLanguage(code).ext;
    assert.strictEqual(got, ext, `${label}: expected ${ext}, got ${got}`);
  }
  // Nothing recognisable keeps the old name, so nothing that used to scan stops scanning.
  assert.strictEqual(pastedSnippetFileName('x = 1'), 'snippet.js');
  assert.strictEqual(pastedSnippetFileName(''), 'snippet.js');
  assert.strictEqual(pastedSnippetFileName(samples[0][2]), 'snippet.py');
  console.log(`  [PASS] ${samples.length} languages detected; unclear code stays snippet.js`);

  assert.strictEqual(fenceLanguageForFile('snippet.py'), 'python');
  assert.strictEqual(fenceLanguageForFile('src/app/page.tsx'), 'tsx');
  assert.strictEqual(fenceLanguageForFile('.env.local'), 'bash');
  assert.strictEqual(fenceLanguageForFile('Makefile'), '');
  assert.strictEqual(fenceLanguageForFile(undefined), '');
  console.log('  [PASS] code blocks are labelled from the file extension');
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Impact text
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- 2. Impact text matches the finding ---');
{
  const nonce = (cwes: string[], extra: Record<string, unknown> = {}): any => ({
    category: 'security', rule: 'CRYPTOGRAPHIC_FAILURE', vulnerabilityClass: 'CRYPTOGRAPHIC_FAILURE',
    title: 'CRYPTOGRAPHIC_FAILURE: snippet.py:138',
    description: 'The AES-GCM nonce is derived from tenant_id and purpose, so it repeats. Nonce reuse can reveal relationships between plaintexts.',
    cwes, ...extra,
  });

  // The exact case from the report: CWE-323 listed with CWE-330.
  for (const cwes of [['CWE-323', 'CWE-330'], ['CWE-330', 'CWE-323'], ['CWE-323'], ['CWE-1204']]) {
    const text = getRealWorldScenario(nonce(cwes));
    assert(/same nonce/i.test(text), `${cwes.join(',')} should get the nonce text, got: ${text}`);
    assert(!/password-reset|guessable/i.test(text), `${cwes.join(',')} must not get the guessable-token text`);
  }
  // No CWE: the description's words are not used to guess ("plaintexts" once picked the
  // "readable passwords" text for this very finding), so there is no impact text at all.
  assert.strictEqual(getRealWorldScenario(nonce([])), '', 'no CWE: no guessed impact');
  // The app's own pattern rules name their problem exactly.
  assert(/inject malicious sql/i.test(getRealWorldScenario({ category: 'security', rule: 'SEC-009', message: 'x' })), 'SEC-009 is SQL');

  // A real weak-randomness finding still gets the guessable-token text.
  const token: any = { category: 'security', rule: 'X', description: 'Reset token uses Math.random().', cwes: ['CWE-330', 'CWE-338'] };
  assert(/guessable/i.test(getRealWorldScenario(token)), 'CWE-330/338 alone keeps the guessable text');

  // The scanner's own impact always wins over any stock text.
  const own = 'Anyone with a copy of the vault database can compare secrets of the same tenant and purpose.';
  assert.strictEqual(getRealWorldScenario(nonce(['CWE-330'], { impact: own })), own);
  assert.strictEqual(getRealWorldScenario(nonce(['CWE-323'], { impact: '  ' })).includes('same nonce'), true,
    'an empty impact falls back to the stock text');
  console.log('  [PASS] nonce reuse gets its own text in any CWE order; the scanner\'s impact comes first');

  const md = generateRemediationMarkdown({ repository: { name: 'paste_snippet' } }, [{
    ...nonce(['CWE-323', 'CWE-330'], { impact: own }),
    primaryLocation: { file: 'snippet.py', line: 138 },
    evidence: [{ snippet: 'def _compute_nonce(self, tenant_id: str, purpose: str) -> bytes:' }],
    suggestion: 'Use os.urandom(12).',
  }]);
  assert(md.includes('```python\ndef _compute_nonce'), 'pasted Python is shown in a python block');
  assert(!md.includes('```javascript'), 'no javascript block for Python code');
  assert(md.includes(own), 'the scanner\'s impact is in the download');
  assert(!/password-reset/i.test(md), 'no password-reset text in the download');
  assert(!md.includes('**Finding:**'), 'the Finding line that repeats the Location is gone');
  console.log('  [PASS] the downloaded report uses the python block and the scanner\'s impact');

  // No impact text: the section is left out, not filled.
  const bare = { ...nonce([]), primaryLocation: { file: 'snippet.py', line: 138 }, suggestion: 'x' };
  const bareMd = generateRemediationMarkdown({ repository: { name: 'paste_snippet' } }, [bare]);
  assert(!bareMd.includes('**What could happen:**'), 'no impact line without an impact');
  assert(!bareMd.includes('## What could happen'), 'no guessed story without an impact either');
  assert(!/get around your app's protections/.test(bareMd), 'no generic filler sentence');
  const fixPrompt = (f: any) => buildSingleFixPrompt(buildIssues([f])[0], 'paste');

  // Proof: the real lines win over the quote; a quote not in the file gets a note everywhere.
  const proof = { ...bare, codeExcerpt: '137| \n138| def _compute_nonce(self):\n139|     return h[:12]', evidence: [{ snippet: 'def _compute_nonce' }], quoteNotFound: true };
  assert(getFindingCode(proof).startsWith('137|'), 'real file lines are shown as the code');
  assert.strictEqual(getFindingCode({ evidence: [{ snippet: 'q' }] }), 'q', 'older scans still show the quote');
  const proofMd = generateRemediationMarkdown({ repository: { name: 'paste_snippet' } }, [proof]);
  assert(proofMd.includes('138| def _compute_nonce'), 'download shows the real lines');
  assert(proofMd.includes(QUOTE_NOT_FOUND_NOTE), 'download warns about the missing quote');
  assert(fixPrompt(proof).includes(QUOTE_NOT_FOUND_NOTE), 'fix prompt warns about the missing quote');
  assert(fixPrompt(proof).includes('Now: def _compute_nonce(self):'), 'fix prompt quotes the flagged real line');
  console.log('  [PASS] empty impact is left out; real code lines and the missing-quote note are shown');
}

// ─────────────────────────────────────────────────────────────────────────────
// 2b. Backend helpers
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- 2b. Precise CWEs, quote check, code excerpt ---');
{
  assert.deepStrictEqual(preciseCwes(['CWE-323', 'CWE-330']), ['CWE-323']);
  assert.deepStrictEqual(preciseCwes(['cwe-330', 'CWE-338']), ['CWE-338']);
  assert.deepStrictEqual(preciseCwes(['CWE-200', 'CWE-209', 'CWE-209']), ['CWE-209']);
  assert.deepStrictEqual(preciseCwes(['CWE-330']), ['CWE-330'], 'a broad CWE alone is kept');
  assert.deepStrictEqual(preciseCwes(['nonsense', '79']), ['CWE-79']);

  const file = 'line one\n  const token = Math.random();\n  return token;\n}';
  assert.strictEqual(quoteInFile(file, 'const token = Math.random();'), true);
  assert.strictEqual(quoteInFile(file, 'const token = crypto.randomUUID();'), false);
  assert.strictEqual(quoteInFile(file, "const key = '***REDACTED***';"), undefined, 'redacted quotes are not judged');
  assert.strictEqual(quoteInFile(file, '}'), undefined, 'nothing distinctive: not judged');
  assert.strictEqual(quoteInFile(undefined, 'const token'), undefined);

  const lines = Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n');
  assert.strictEqual(codeExcerpt(lines, 5), '3| l3\n4| l4\n5| l5\n6| l6\n7| l7');
  assert.strictEqual(codeExcerpt(lines, 1), '1| l1\n2| l2\n3| l3');
  assert.strictEqual(codeExcerpt(lines, 99), undefined);
  assert.strictEqual(codeExcerpt('a\n\n\nb', 1), '1| a', 'blank edge lines are trimmed');
  console.log('  [PASS] broad CWEs give way, made-up quotes are caught, excerpts are numbered');
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Backend keeps the scanner's impact
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- 3. Backend carries the impact into the report ---');
{
  const code = `import hashlib

class EnvelopeCipher:
    def _compute_nonce(self, tenant_id: str, purpose: str) -> bytes:
        material = f"{tenant_id}:{purpose}".encode("utf-8")
        return hashlib.sha256(material).digest()[:12]
`;
  const pkg: any = {
    repository: 'paste_snippet', prNumber: 0, commitSha: 'paste',
    changedFiles: [{ path: 'snippet.py', content: code, deleted: false }],
    fullRepositoryFiles: [], dependencies: [],
    metadata: { totalSecretsReplaced: 0, replacementTypes: {}, ignoredReplacements: 0, processingTimeMs: 0 },
  };
  const finding = (withImpact: boolean) => ({
    criterionId: CryptographySpec.criteria[0].id,
    vulnerabilityClass: 'CRYPTOGRAPHIC_FAILURE',
    cwes: ['CWE-330', 'CWE-323'],
    primaryLocation: { file: 'snippet.py', line: 4 },
    title: 'Deterministic AES-GCM nonce',
    severity: 'critical',
    description: 'The nonce is derived from tenant_id and purpose, so it repeats for every secret.',
    ...(withImpact ? { impact: '  Someone with a copy of the database can compare secrets of one tenant.  ' } : {}),
    suggestion: 'Use os.urandom(12) in encrypt(); the nonce is already stored per row.',
    evidence: [{ file: 'snippet.py', line: 4, snippet: 'def _compute_nonce(self, tenant_id: str, purpose: str) -> bytes:', explanation: 'Same inputs, same nonce.' }],
  });
  const answer = (withImpact: boolean, quote?: string) => {
    const f: any = finding(withImpact);
    if (quote) f.evidence[0].snippet = quote;
    return JSON.stringify({ verdict: 'FAIL', applicability: 'APPLICABLE', confidence: 0.95, summary: 'Nonce reuse.', findings: [f] });
  };

  const run = async (withImpact: boolean, quote?: string) => {
    const provider: any = { name: 'fake', generateContent: async () => ({ text: answer(withImpact, quote) }) };
    return new CheckpointRunner(provider, 'fake-model').run(pkg, 'framework', CryptographySpec);
  };

  const withImpact = await run(true);
  assert.strictEqual(withImpact.status, 'completed', `check should complete: ${withImpact.error ?? ''}`);
  assert.strictEqual(withImpact.findings[0].impact, 'Someone with a copy of the database can compare secrets of one tenant.');
  assert.deepStrictEqual(withImpact.findings[0].cwes, ['CWE-323'], 'the broad CWE-330 is dropped');
  assert(withImpact.findings[0].codeExcerpt?.includes('6|         return hashlib.sha256(material).digest()[:12]'),
    `the real line that proves the bug is shown, got: ${withImpact.findings[0].codeExcerpt}`);
  assert.strictEqual(withImpact.findings[0].quoteNotFound, undefined, 'a real quote is not flagged');

  const madeUp = await run(true, 'nonce = hashlib.md5(tenant_id).digest()');
  assert.strictEqual(madeUp.findings[0].quoteNotFound, true, 'a quote that is not in the file is flagged');

  const aggregated = new FindingAggregator().aggregate([withImpact]);
  assert.strictEqual(aggregated[0].impact, withImpact.findings[0].impact, 'the merge step keeps the impact');
  assert.strictEqual(aggregated[0].codeExcerpt, withImpact.findings[0].codeExcerpt, 'the merge step keeps the excerpt');
  const report: any = new ReportGenerator().generate([withImpact], aggregated, 1, {
    owner: 'u', name: 'paste_snippet', prNumber: 0, commitSha: 'paste', provider: 'paste',
  } as any);
  const all = [...report.findings.critical, ...report.findings.warning, ...report.findings.info];
  assert.strictEqual(all[0].impact, withImpact.findings[0].impact, 'the report keeps the impact');
  assert.strictEqual(all[0].codeExcerpt, withImpact.findings[0].codeExcerpt, 'the report keeps the excerpt');
  const madeUpReport: any = new ReportGenerator().generate([madeUp], new FindingAggregator().aggregate([madeUp]), 1, {
    owner: 'u', name: 'paste_snippet', prNumber: 0, commitSha: 'paste', provider: 'paste',
  } as any);
  assert.strictEqual(madeUpReport.findings.critical[0].quoteNotFound, true, 'the report keeps the missing-quote flag');

  // An answer without an impact is still accepted: the check must not fail over it.
  const withoutImpact = await run(false);
  assert.strictEqual(withoutImpact.status, 'completed', `answer without impact should still complete: ${withoutImpact.error ?? ''}`);
  assert.strictEqual('impact' in withoutImpact.findings[0], false);
  console.log('  [PASS] impact, excerpt and missing-quote flag go parser → merge → report; precise CWEs only');
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Eval wording checks
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- 4. Evals check the report wording ---');
{
  const scenario = CryptographyEvalDataset.scenarios.find(s => s.id === 'CRYPTO-FAIL-NONCE-REUSE')!;
  assert(scenario, 'the vault nonce scenario is in the crypto dataset');
  const result = (f: Record<string, unknown>): any => ({ findings: [{ criterionId: 'CRYPTO-C4', ...f }] });

  const good = checkReportText(scenario, result({
    impact: 'Anyone with a copy of the database can compare secrets encrypted for the same tenant and purpose.',
    suggestion: 'The nonce is already stored with each secret. Generate it with os.urandom(12) in encrypt().',
  }));
  assert.deepStrictEqual(good, [], `a correct finding has no wording issues, got ${good.join('; ')}`);

  const bad = checkReportText(scenario, result({
    impact: 'An attacker can work out a valid password-reset link.',
    suggestion: 'Use os.urandom(12) and persist the nonce alongside the ciphertext.',
    quoteNotFound: true,
  }));
  assert.strictEqual(bad.length, 3, `wrong impact, needless fix step and made-up quote are all caught, got ${bad.join('; ')}`);
  assert.deepStrictEqual(checkReportText({}, result({ suggestion: 'x' })), ['finding 1 (CRYPTO-C4): no impact text']);
  // The wording a real run produced, and wording that is fine.
  const impact = 'Anyone with a copy of the database can compare secrets encrypted for the same tenant.';
  assert.strictEqual(checkReportText(scenario, result({ impact, suggestion: 'Use a fresh nonce, and persist or return that nonce with the ciphertext.' })).length, 1);
  assert.strictEqual(checkReportText(scenario, result({ impact, suggestion: 'encrypt() already returns the nonce and it is already stored; only generate it with os.urandom(12).' })).length, 0);
  console.log('  [PASS] wrong impact, needless fix steps, made-up quotes and missing impact are counted');
}

// ─────────────────────────────────────────────────────────────────────────────
// The card shows the whole faulty block
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- The code box holds the whole function around the finding ---');
{
  const py = 'import os\n\nclass TenantVault:\n    def __init__(self, key):\n        self._aes = AESGCM(key)\n\n    def _nonce(self, tenant_id, purpose):\n        digest = hashlib.sha256(tenant_id.encode()).digest()\n        return digest[:12]\n\n    def encrypt(self, t):\n        return self._nonce(t, "x")\n';
  assert.strictEqual(codeExcerpt(py, 8), '7|     def _nonce(self, tenant_id, purpose):\n8|         digest = hashlib.sha256(tenant_id.encode()).digest()\n9|         return digest[:12]', 'a Python method, start to end');

  const ts = 'import { db } from "@/lib/db";\n\nexport async function GET(\n  req: Request,\n  { params }: { params: { id: string } }\n) {\n  const order = await db.order.findUnique({\n    where: { id: params.id },\n  });\n  return Response.json(order);\n}\n\nexport const x = 1;\n';
  const block = codeExcerpt(ts, 8)!;
  assert(block.startsWith('3| export async function GET('), block);
  assert(block.endsWith('11| }'), block);
  assert(!block.includes('export const x'), 'stops at the end of the function');

  const route = 'app.post("/login", async (req, res) => {\n  const user = await db.query("SELECT * FROM users WHERE email = \'" + req.body.email + "\'");\n  res.json(user);\n});\n';
  assert.strictEqual(codeExcerpt(route, 2)!.split('\n').length, 4, 'an Express route handler, start to end');

  const top = 'import Stripe from "stripe";\n\nconst stripe = new Stripe(process.env.KEY);\n\nexport function a() {}\n';
  assert.strictEqual(codeExcerpt(top, 3), '1| import Stripe from "stripe";\n2| \n3| const stripe = new Stripe(process.env.KEY);\n4| \n5| export function a() {}', 'a top-level line keeps the lines around it');

  const huge = 'function big() {\n' + Array.from({ length: 200 }, (_, i) => `  step${i}();`).join('\n') + '\n}\n';
  const cut = codeExcerpt(huge, 120)!.split('\n');
  assert(cut.length <= 51 && cut.some(l => l.startsWith('120| ')), 'a very long function is cut to the lines around the finding');
  console.log('  [PASS] whole functions for Python, TypeScript and route handlers; top-level and long code stay short');
}

// ─────────────────────────────────────────────────────────────────────────────
// "What this means for you": the AI's answer is checked before it is kept
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- "What this means for you" is checked before it is kept ---');
await (async () => {
  const refs = { f1: 'a', f2: 'b' };
  const ok = parseImpactSummary('```json\n{"paragraphs":[{"lead":"Your Stripe account is open.","text":"The leaked key [f1] lets anyone charge cards. [f9]"}],"bottomLine":"Money could be taken [f1]."}\n```', refs)!;
  assert.deepStrictEqual(ok, { paragraphs: [{ lead: 'Your Stripe account is open', text: 'The leaked key [f1] lets anyone charge cards.' }], bottomLine: 'Money could be taken.', refs });
  assert.strictEqual(parseImpactSummary('{"paragraphs":[{"text":"The checkpoint found [f1]."}]}', refs), null, 'an answer that talks about the checks is dropped');
  assert.strictEqual(parseImpactSummary('{"paragraphs":[{"text":"Issue CWE-79 [f1]."}]}', refs), null, 'jargon is dropped');
  assert.strictEqual(parseImpactSummary('{"paragraphs":[{"text":"No citations here."}]}', refs), null, 'an answer that cites no issue is dropped');
  assert.strictEqual(parseImpactSummary('not json', refs), null);
  const grouped = parseImpactSummary('{"paragraphs":[{"text":"Both [f1, f2] and [f2 and f9] matter."}],"bottomLine":"Attackers can fully take over your application [f1]."}', refs)!;
  assert.strictEqual(grouped.paragraphs[0].text, 'Both [f1] [f2] and [f2] matter.', 'grouped citations are split; unknown ids dropped');
  assert.strictEqual(grouped.bottomLine, undefined, 'a sweeping bottom line is left out, the rest is kept');
  assert(/one id per bracket/.test(IMPACT_SUMMARY_SYSTEM) && /causes, enables or makes another worse/.test(IMPACT_SUMMARY_SYSTEM));

  const inputs = summaryInputs([{ findingId: 'x', severity: 'info' }, { findingId: 'y', severity: 'critical', description: 'Key in code', impact: 'Money taken' }]);
  assert.deepStrictEqual(inputs.map(i => [i.ref, i.finding.findingId]), [['f1', 'y'], ['f2', 'x']], 'most severe first');
  const prompt = buildImpactPrompt(inputs);
  assert(prompt.includes('[f1] severity: critical') && prompt.includes('What could happen: Money taken'));
  assert(!/checkpoint|checker/i.test(IMPACT_SUMMARY_SYSTEM.replace(/how the review was done/, '')), 'the instructions name no checks');

  const failing = { name: 't', generateContent: () => Promise.reject(new Error('down')) };
  const warn = console.warn; console.warn = () => {};
  assert.strictEqual(await writeImpactSummary(failing as any, 'm', [{ findingId: 'y', severity: 'critical' }]), null, 'a failed call leaves the section out');
  console.warn = warn;
  let calls = 0;
  const good = { name: 't', generateContent: async () => { calls++; return { text: '{"paragraphs":[{"lead":"Leaked key","text":"It can be copied [f1]."}]}' }; } };
  assert.strictEqual(await writeImpactSummary(good as any, 'm', []), null, 'no findings: no call');
  assert.strictEqual(calls, 0);
  assert.deepStrictEqual(await writeImpactSummary(good as any, 'm', [{ findingId: 'y', severity: 'critical' }]), { paragraphs: [{ lead: 'Leaked key', text: 'It can be copied [f1].' }], refs: { f1: 'y' } });
  console.log('  [PASS] citations kept only for real issues; talk of checks, jargon and failed calls leave it out');
})();

// ─────────────────────────────────────────────────────────────────────────────
// One problem flagged by two checks under different CWE ids is one issue
// ─────────────────────────────────────────────────────────────────────────────
console.log('\n--- One line flagged by two checks is one issue ---');
{
  const quote = 'const decoded = jwt.decode(rawToken, { json: true });';
  const finding = (id: string, cls: string, cwe: string, line: number, snippet: string, desc: string): any => ({
    findingId: id, title: `${cls}: snippet.js:${line}`, description: desc, severity: 'critical', vulnerabilityClass: cls,
    primaryLocation: { file: 'snippet.js', line }, evidence: [{ file: 'snippet.js', line, snippet }], suggestion: 's', cwes: [cwe],
  });
  const result = (checkpointId: string, confidence: number, findings: any[]): any => ({
    checkpointId, checkpointName: checkpointId, status: 'completed', confidence, findings,
  });
  const merged = new FindingAggregator().aggregate([
    result('AUTHZ', 0.9, [finding('a1', 'BUSINESS_LOGIC_FLAW', 'CWE-269', 134, quote, 'Role comes from an unverified token.')]),
    result('JWT', 0.8, [finding('j1', 'JWT_SECURITY', 'CWE-347', 134, quote, 'jwt.decode does not verify the signature.')]),
  ]);
  assert.strictEqual(merged.length, 1, 'the same line and quote from two checks is one issue');
  assert.strictEqual(merged[0].vulnerabilityClass, 'JWT_SECURITY', 'the precise label wins over the catch-all one');
  assert.strictEqual(merged[0].cwes[0], 'CWE-347', "the chosen finding's CWE comes first");
  assert.deepStrictEqual([...merged[0].contributingCheckpoints].sort(), ['AUTHZ', 'JWT']);

  // Kept apart: a different line, a different quote, or two findings from one check.
  const otherLine = new FindingAggregator().aggregate([
    result('AUTHZ', 0.9, [finding('a1', 'BUSINESS_LOGIC_FLAW', 'CWE-269', 177, 'if (req.principal.role !== "admin") {', 'Role from token.')]),
    result('JWT', 0.8, [finding('j1', 'JWT_SECURITY', 'CWE-347', 134, quote, 'No signature check.')]),
  ]);
  assert.strictEqual(otherLine.length, 2, 'different lines stay separate');
  const sameCheck = new FindingAggregator().aggregate([
    result('JWT', 0.8, [
      finding('j1', 'JWT_SECURITY', 'CWE-347', 134, quote, 'No signature check.'),
      finding('j2', 'AUTH_BYPASS', 'CWE-613', 134, quote, 'Expired tokens are accepted forever.'),
    ]),
  ]);
  assert.strictEqual(sameCheck.length, 2, 'one check reporting two problems on a line meant two');
  console.log('  [PASS] merged across checks by line and quote; precise label and CWE kept; real separate problems stay apart');
}

console.log('\nAll report accuracy tests passed.');
