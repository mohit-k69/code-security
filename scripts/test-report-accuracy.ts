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
import { getRealWorldScenario } from '../src/lib/findingsGrouping';
import { generateRemediationMarkdown } from '../src/components/workflows/SecurityReportPanel';
import { CheckpointRunner } from '../supabase/functions/analyze-repository/services/CheckpointRunner.ts';
import { FindingAggregator } from '../supabase/functions/analyze-repository/orchestrator/aggregator/FindingAggregator.ts';
import { ReportGenerator } from '../supabase/functions/analyze-repository/orchestrator/report/ReportGenerator.ts';
import { CryptographySpec } from '../supabase/functions/analyze-repository/prompts/specifications/CryptographySpec.ts';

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
  // No CWE: the description's words decide, and "plaintexts" must not win over "nonce reuse".
  const noCwe = getRealWorldScenario(nonce([]));
  assert(/same nonce/i.test(noCwe), `no CWE should still get the nonce text, got: ${noCwe}`);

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
  console.log('  [PASS] the downloaded report uses the python block and the scanner\'s impact');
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
    cwes: ['CWE-323'],
    primaryLocation: { file: 'snippet.py', line: 4 },
    title: 'Deterministic AES-GCM nonce',
    severity: 'critical',
    description: 'The nonce is derived from tenant_id and purpose, so it repeats for every secret.',
    ...(withImpact ? { impact: '  Someone with a copy of the database can compare secrets of one tenant.  ' } : {}),
    suggestion: 'Use os.urandom(12) in encrypt(); the nonce is already stored per row.',
    evidence: [{ file: 'snippet.py', line: 4, snippet: 'def _compute_nonce(self, tenant_id: str, purpose: str) -> bytes:', explanation: 'Same inputs, same nonce.' }],
  });
  const answer = (withImpact: boolean) => JSON.stringify({
    verdict: 'FAIL', applicability: 'APPLICABLE', confidence: 0.95, summary: 'Nonce reuse.', findings: [finding(withImpact)],
  });

  const run = async (withImpact: boolean) => {
    const provider: any = { name: 'fake', generateContent: async () => ({ text: answer(withImpact) }) };
    return new CheckpointRunner(provider, 'fake-model').run(pkg, 'framework', CryptographySpec);
  };

  const withImpact = await run(true);
  assert.strictEqual(withImpact.status, 'completed', `check should complete: ${withImpact.error ?? ''}`);
  assert.strictEqual(withImpact.findings[0].impact, 'Someone with a copy of the database can compare secrets of one tenant.');

  const aggregated = new FindingAggregator().aggregate([withImpact]);
  assert.strictEqual(aggregated[0].impact, withImpact.findings[0].impact, 'the merge step keeps the impact');
  const report: any = new ReportGenerator().generate([withImpact], aggregated, 1, {
    owner: 'u', name: 'paste_snippet', prNumber: 0, commitSha: 'paste', provider: 'paste',
  } as any);
  const all = [...report.findings.critical, ...report.findings.warning, ...report.findings.info];
  assert.strictEqual(all[0].impact, withImpact.findings[0].impact, 'the report keeps the impact');

  // An answer without an impact is still accepted: the check must not fail over it.
  const withoutImpact = await run(false);
  assert.strictEqual(withoutImpact.status, 'completed', `answer without impact should still complete: ${withoutImpact.error ?? ''}`);
  assert.strictEqual('impact' in withoutImpact.findings[0], false);
  console.log('  [PASS] impact goes parser → merge → report; a missing impact does not fail the check');
}

console.log('\nAll report accuracy tests passed.');
