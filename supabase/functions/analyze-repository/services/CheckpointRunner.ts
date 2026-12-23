// ─── Checkpoint Runner v2.1 ──────────────────────────────────────
// Single checkpoint execution engine decoupled from LLM providers.
// Receives an ILLMProvider via dependency injection.
//
// Provider responsibilities:
//   - Request construction
//   - Execution and Retries
//   - Timeouts
//   - Parsing raw text response
//
// Runner responsibilities:
//   - Building the review prompt strings
//   - Validating the AI response against the schema
//   - Generating deterministic finding IDs
//   - Returning CheckpointResult

import { SanitizedContextPackage } from "./types.ts";
import type { ReviewSpecification } from "../prompts/specifications/ReviewSpecification.ts";
import type { ILLMProvider, TokenUsage, ProviderResponse } from "../orchestrator/providers/ILLMProvider.ts";
import { FindingGuardrail } from "./FindingGuardrail.ts";
import { preciseCwes, quoteInFile, codeExcerpt } from "./FindingText.ts";
import { VulnerabilityClass } from "../orchestrator/types/VulnerabilityClass.ts";
import { ProviderError } from "../orchestrator/providers/ProviderError.ts";
import { SECURITY_REVIEW_FRAMEWORK } from "../prompts/SecurityReviewFramework.ts";
import { numberLines, stripLineNumbers, findFile, snapLine } from "./LineNumbers.ts";

/** Helper to encode ArrayBuffer to hex string */
type ScanKind = "pr" | "project" | "paste";

/** What the code under review is: a PR's changes, the whole project, or a pasted snippet. */
export function scanKind(pkg: SanitizedContextPackage): ScanKind {
  if (pkg.repository.endsWith("paste_snippet")) return "paste";
  return pkg.prNumber > 0 ? "pr" : "project";
}

/** The "Scan" section: tells the model what it is looking at, and the rules that differ by scan type. */
export function describeScan(pkg: SanitizedContextPackage): string {
  switch (scanKind(pkg)) {
    case "pr":
      return `## Scan

**Type:** Pull request #${pkg.prNumber} in ${pkg.repository} (commit ${pkg.commitSha}).
The changed files are the code under review. Report issues in the changed code.`;
    case "project":
      return `## Scan

**Type:** Whole project: the latest code on the default branch of ${pkg.repository} (commit ${pkg.commitSha}).
There is no diff: every file under review is current code. Report issues anywhere in these files.`;
    case "paste":
      return `## Scan

**Type:** Pasted code snippet. A user pasted this code into the app; it is not a whole application.
- Review what the snippet does. Do not return NOT_VERIFIED merely because it is not the entire application.
- A small, self-contained, safe snippet is PASS. A clearly vulnerable snippet is FAIL.
- A partial function (for example \`export const processPayment = ...\`) whose unseen caller might be the security boundary is NOT_VERIFIED.
- A route or handler without visible authorization logic is not broken access control unless the code directly shows a bypass or a flawed check.`;
  }
}

function encodeHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

// Re-export so existing consumers don't break
export type { ReviewSpecification } from "../prompts/specifications/ReviewSpecification.ts";
export type { EvaluationCriterion } from "../prompts/specifications/ReviewSpecification.ts";

// ─── Output Types ────────────────────────────────────────────────

export type CheckpointVerdict = "PASS" | "FAIL" | "NOT_VERIFIED";

export interface Location {
  file: string;
  line: number;
}

export interface CheckpointEvidence {
  file: string;
  line: number;
  snippet: string;
  explanation: string;
}

export interface CheckpointFinding {
  findingId: string; // Generated deterministically by the backend
  criterionId: string;
  vulnerabilityClass: VulnerabilityClass;
  cwes: string[];
  primaryLocation: Location;
  title: string;
  severity: "critical" | "warning" | "info";
  description: string;
  /** What could happen if exploited, written by the model for this code. Optional: older answers lack it. */
  impact?: string;
  /** The real file lines around primaryLocation, numbered ("12| code"), taken by the app, not the model. */
  codeExcerpt?: string;
  /** Set when none of the model's quoted code can be found in the file it names. */
  quoteNotFound?: boolean;
  suggestion: string;
  evidence: CheckpointEvidence[];
}

export interface ExecutionMetadata {
  executionTimeMs: number;
  llmDurationMs: number;
  model: string;
  timestamp: string;
  tokenUsage?: TokenUsage;
}

export interface CheckpointResult {
  checkpointId: string;
  checkpointName: string;
  verdict: CheckpointVerdict;
  applicability: "APPLICABLE" | "NOT_APPLICABLE" | "UNKNOWN";
  confidence: number;
  summary: string;
  findings: CheckpointFinding[];
  status: "completed" | "error";
  error?: string;
  /** For NOT_VERIFIED: the code the verdict depends on that was not shown, as the model named it */
  missingContext?: string[];
  /** Set by the guardrail when it set aside every finding of a FAIL, leaving the check undecided */
  unconfirmed?: boolean;
  /** What the guardrail set aside: kind and place only, so the report can say what to look at */
  unconfirmedFindings?: UnconfirmedFinding[];
  execution: ExecutionMetadata;
}

/** A possible problem the guardrail could not confirm: its kind and where it is. */
export interface UnconfirmedFinding {
  vulnerabilityClass: string;
  cwes: string[];
  file: string | null;
  line: number | null;
}

// ─── Checkpoint Runner ──────────────────────────────────────────

export class CheckpointRunner {
  private provider: ILLMProvider;
  private model: string | undefined;

  /**
   * Initializes the runner with an injected LLM provider.
   * @param provider The provider implementation (e.g., GeminiProvider, OpenRouterProvider)
   * @param model Optional model override
   */
  constructor(provider: ILLMProvider, model?: string) {
    this.provider = provider;
    this.model = model;
  }

  /**
   * Execute a single checkpoint against a sanitized context package.
   */
  public async run(
    sanitizedPackage: SanitizedContextPackage,
    frameworkPrompt: string,
    spec: ReviewSpecification
  ): Promise<CheckpointResult> {
    const startTime = performance.now();
    const effectiveModel = this.model || "default";

    try {
      const userPrompt = this.buildUserPrompt(sanitizedPackage, spec);
      
      // ─── TEMPORARY DIAGNOSTIC INSTRUMENTATION ─────────────────
      // Remove after verifying context correctness.
      const changedFilePaths = sanitizedPackage.changedFiles.map(f => f.path);
      const depFilePaths = sanitizedPackage.dependencies.map(d => d.path);
      const allPaths = [...changedFilePaths, ...depFilePaths];
      const suspectFiles = [
        "server/controllers/userController.js",
        "server/utils/generateToken.js",
      ];
      const suspectInContext = suspectFiles.filter(s =>
        allPaths.some(p => p.includes(s)) || userPrompt.includes(s)
      );

      console.log("\n" + "═".repeat(80));
      console.log("🔍 CHECKPOINT RUNNER DIAGNOSTIC");
      console.log("═".repeat(80));
      console.log(`Checkpoint:       ${spec.id} — ${spec.name}`);
      console.log(`Repository:       ${sanitizedPackage.repository}`);
      console.log(`PR Number:        #${sanitizedPackage.prNumber}`);
      console.log(`Commit SHA:       ${sanitizedPackage.commitSha}`);
      console.log(`Changed Files (${changedFilePaths.length}):`);
      changedFilePaths.forEach(p => console.log(`  • ${p}`));
      console.log(`Dependency Files (${depFilePaths.length}):`);
      depFilePaths.forEach(p => console.log(`  • ${p}`));
      console.log(`Total files in context: ${allPaths.length}`);
      console.log(`Prompt length:    ${userPrompt.length} chars`);
      console.log(`Suspect files found in context: ${suspectInContext.length > 0 ? suspectInContext.join(", ") : "NONE"}`);
      // Safe preview: first 500 chars of the context section only (no secrets)
      const contextStart = userPrompt.indexOf("## Pull Request Context");
      const contextPreview = contextStart >= 0
        ? userPrompt.substring(contextStart, contextStart + 500)
        : "(context section not found)";
      console.log(`Context preview:\n${contextPreview}`);
      console.log("═".repeat(80) + "\n");
      // ─── END DIAGNOSTIC ───────────────────────────────────────

      // 2. Call the model and check its answer. A check that fails quickly (rate limit, provider
      //    busy, malformed answer) is tried once more, so one hiccup does not leave a gap in the
      //    report. Not retried: a missing/invalid key, a timeout, or a first try that already
      //    took long (the scan has to finish within the edge function's time limit).
      const attempt = async (): Promise<CheckpointResult> => {
        const llmStartTime = Date.now();
        const response: ProviderResponse = await this.provider.generateContent(
          frameworkPrompt,
          userPrompt,
          this.model
        );
        const llmDurationMs = Date.now() - llmStartTime;
        return await this.validateResponse(
          response.text,
          sanitizedPackage,
          spec,
          this.provider.name,
          startTime,
          llmDurationMs,
          response.usage
        );
      };

      try {
        return await attempt();
      } catch (firstErr: any) {
        if (!this.shouldRetry(firstErr, startTime)) throw firstErr;
        console.warn(`[CheckpointRunner] ${spec.id} failed (${firstErr?.message}); trying once more.`);
        await new Promise(resolve => setTimeout(resolve, this.retryDelayMs));
        return await attempt();
      }
    } catch (err: any) {
      // Return a structured error, letting the orchestrator decide if it ruins the whole run
      return this.buildErrorResult(spec, this.provider.name, startTime, err.message);
    }
  }

  /** Wait before the second try; tests set it to 0. */
  public retryDelayMs = 2000;

  /** Longest first try after which there is no second one (keeps the scan inside the time limit). */
  private static readonly RETRY_BUDGET_MS = 25000;

  private shouldRetry(err: any, startTime: number): boolean {
    if (performance.now() - startTime > CheckpointRunner.RETRY_BUDGET_MS) return false;
    if (err instanceof ProviderError) {
      return err.type !== "AUTH_FAILURE" && err.type !== "TIMEOUT";
    }
    return true; // malformed or incomplete answer from the model
  }

  // ─── Private Methods ────────────────────────────────────────────

  /**
   * Construct the combined user prompt for the provider.
   */
  private buildUserPrompt(
    sanitizedPackage: SanitizedContextPackage,
    spec: ReviewSpecification
  ): string {
    // Rules shared by every check live in SECURITY_REVIEW_FRAMEWORK (the system
    // prompt). This prompt adds only the check, the scan and the answer format.

    // ── Section 1: Review Specification ──────────────────────────
    const criteriaBlock = spec.criteria.length > 0
      ? `### Evaluation Criteria\n\n| # | Criterion | Description |\n|---|-----------|-------------|\n${spec.criteria.map(c => `| ${c.id} | ${c.name} | ${c.description} |`).join("\n")}\n`
      : "";

    const checkRules = spec.promptInstruction.trim()
      ? `### Check-Specific Rules\n\n${spec.promptInstruction.trim()}\n`
      : "";

    const specSection = `
## Review Specification

**Checkpoint ID:** ${spec.id}
**Checkpoint Name:** ${spec.name}
**Version:** ${spec.version}
**Category:** ${spec.category}
**Description:** ${spec.description}

${criteriaBlock}${checkRules}
`.trim();

    // ── Section 2: Scan and code ─────────────────────────────────
    const scanSection = describeScan(sanitizedPackage);

    const reviewedFilesBlock = sanitizedPackage.changedFiles
      .map(f => {
        if (f.deleted) return `--- ${f.path} [DELETED] ---`;
        return `--- ${f.path} ---\n${f.content ? numberLines(f.content) : "(no content)"}`;
      })
      .join("\n\n");

    const dependencyBlock = sanitizedPackage.dependencies.length > 0
      ? sanitizedPackage.dependencies
          .map(d => `--- ${d.path} ---\n${numberLines(d.content ?? "")}`)
          .join("\n\n")
      : "(no dependency files)";

    const contextSection = `
${scanSection}

### ${scanKind(sanitizedPackage) === "pr" ? "Changed Files" : "Files Under Review"}

${reviewedFilesBlock}

### Dependency Files (context only)

${dependencyBlock}
`.trim();

    // ── Section 3: Required Output JSON Schema ───────────────────
    const allowedClasses = Object.values(VulnerabilityClass).join(", ");
    const outputSchemaSection = `
## Required Output JSON Schema

Respond with one JSON object matching this schema and nothing else: no text before or after it, no code fence.

Each code line above is shown as "<line number>| <code>". The number is not part of the code: give it as "line", and quote only the code after "| " in "snippet".

{
  "verdict": "PASS" | "FAIL" | "NOT_VERIFIED",
  "applicability": "APPLICABLE" | "NOT_APPLICABLE",
  "confidence": <number between 0.0 and 1.0>,
  "summary": "<one paragraph: what you checked, what you found, and anything you could not verify>",
  "missingContext": ["<only with NOT_VERIFIED and APPLICABLE: each piece of code the verdict depends on that is not shown, named as the code names it, e.g. \"requireAdmin() imported from ./middleware/auth\">"],
  "findings": [
    {
      "criterionId": "<exact criterion ID from the specification, e.g. ${spec.criteria[0]?.id ?? "AUTH-C1"}>",
      "vulnerabilityClass": "<exactly one of: ${allowedClasses}>",
      "cwes": ["<CWE-ID>"], // CWE IDs as strings, or [] if none maps with confidence
      "primaryLocation": {
        "file": "<file path of the root cause>",
        "line": <line number>
      },
      "title": "<short title>",
      "severity": "critical" | "warning" | "info",
      "description": "<what is wrong and the concrete risk>",
      "impact": "<what could happen if this flaw in this code is exploited>",
      "suggestion": "<only the changes this code is missing; a step the code already takes is named as already done, never asked for>",
      "evidence": [
        {
          "file": "<file path>",
          "line": <line number>,
          "snippet": "<relevant code, secrets redacted>",
          "explanation": "<why this proves the issue>"
        }
      ]
    }
  ]
}
`.trim();

    return [
      specSection,
      contextSection,
      outputSchemaSection,
    ].join("\n\n---\n\n");
  }

  /**
   * Generates a deterministic finding ID based on normalized attributes.
   */
  private async generateFindingId(vulnClass: string, file: string, line: number): Promise<string> {
    const raw = `${vulnClass}|${file}|${line}`;
    const data = new TextEncoder().encode(raw);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    return encodeHex(hashBuffer).substring(0, 16);
  }

  /**
   * Validate the raw LLM response against the full checkpoint schema.
   * Returns a valid CheckpointResult or throws.
   */
  private async validateResponse(
    rawText: string,
    sanitizedPackage: SanitizedContextPackage,
    spec: ReviewSpecification,
    providerName: string,
    startTime: number,
    llmDurationMs: number,
    tokenUsage?: TokenUsage
  ): Promise<CheckpointResult> {

    // 1. Parse JSON
    let parsed: any;
    try {
      const cleanText = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      parsed = JSON.parse(cleanText);
    } catch {
      throw new Error(`LLM response is not valid JSON: ${rawText.slice(0, 200)}`);
    }

    // 2. Validate verdict
    const validVerdicts: CheckpointVerdict[] = ["PASS", "FAIL", "NOT_VERIFIED"];
    if (!parsed.verdict || !validVerdicts.includes(parsed.verdict)) {
      throw new Error(`Invalid or missing verdict. Got: "${parsed.verdict}"`);
    }

    // 2.5 Parse Applicability
    let applicability: "APPLICABLE" | "NOT_APPLICABLE" | "UNKNOWN" = "UNKNOWN";
    if (parsed.applicability === "APPLICABLE" || parsed.applicability === "NOT_APPLICABLE") {
      applicability = parsed.applicability;
    }

    // 3. Validate confidence
    if (typeof parsed.confidence !== "number" || parsed.confidence < 0 || parsed.confidence > 1) {
      throw new Error(`Invalid confidence. Expected 0.0–1.0, got: ${parsed.confidence}`);
    }

    // 4. Validate summary
    if (typeof parsed.summary !== "string" || parsed.summary.trim().length === 0) {
      throw new Error("Missing or empty summary field.");
    }

    // 5. Validate findings array
    if (!Array.isArray(parsed.findings)) {
      throw new Error("Missing or invalid findings array.");
    }

    const validSeverities = ["critical", "warning", "info"];
    const validatedFindings: CheckpointFinding[] = [];
    const reviewedFiles = [...sanitizedPackage.changedFiles, ...sanitizedPackage.dependencies];

    const allowedClasses = Object.values(VulnerabilityClass) as string[];

    for (let i = 0; i < parsed.findings.length; i++) {
      const f = parsed.findings[i];
      const prefix = `findings[${i}]`;

      if (typeof f.criterionId !== "string" || f.criterionId.trim().length === 0) {
        throw new Error(`${prefix}: missing or empty criterionId.`);
      }
      
      if (!allowedClasses.includes(f.vulnerabilityClass)) {
        throw new Error(`${prefix}: invalid vulnerabilityClass "${f.vulnerabilityClass}". Must be one of: ${allowedClasses.join(", ")}`);
      }

      if (!f.primaryLocation || typeof f.primaryLocation.file !== "string" || typeof f.primaryLocation.line !== "number") {
        throw new Error(`${prefix}: missing or invalid primaryLocation. Requires file (string) and line (number).`);
      }

      if (typeof f.title !== "string" || f.title.trim().length === 0) {
        throw new Error(`${prefix}: missing or empty title.`);
      }
      if (!validSeverities.includes(f.severity)) {
        throw new Error(`${prefix}: invalid severity "${f.severity}".`);
      }
      if (typeof f.description !== "string" || f.description.trim().length === 0) {
        throw new Error(`${prefix}: missing or empty description.`);
      }
      if (typeof f.suggestion !== "string" || f.suggestion.trim().length === 0) {
        throw new Error(`${prefix}: missing or empty suggestion.`);
      }

      // Validate evidence array
      const validatedEvidence: CheckpointEvidence[] = [];
      if (Array.isArray(f.evidence)) {
        for (let j = 0; j < f.evidence.length; j++) {
          const e = f.evidence[j];
          const ePrefix = `${prefix}.evidence[${j}]`;

          if (typeof e.file !== "string") {
            throw new Error(`${ePrefix}: missing file path.`);
          }
          if (typeof e.line !== "number") {
            throw new Error(`${ePrefix}: missing or invalid line number.`);
          }
          if (typeof e.snippet !== "string") {
            throw new Error(`${ePrefix}: missing snippet.`);
          }
          if (typeof e.explanation !== "string") {
            throw new Error(`${ePrefix}: missing explanation.`);
          }

          const snippet = stripLineNumbers(e.snippet);
          validatedEvidence.push({
            file: e.file,
            line: snapLine(findFile(reviewedFiles, e.file)?.content, e.line, snippet),
            snippet,
            explanation: e.explanation,
          });
        }
      }

      // Move the reported line to the quoted code if the line it names holds none of it.
      const primaryFile = findFile(reviewedFiles, f.primaryLocation.file);
      const primarySnippet = validatedEvidence.find(e => findFile(reviewedFiles, e.file) === primaryFile)?.snippet ?? "";
      const primaryLine = snapLine(primaryFile?.content, f.primaryLocation.line, primarySnippet);

      const findingId = await this.generateFindingId(f.vulnerabilityClass, f.primaryLocation.file, primaryLine);

      // Proof comes from the file, not from the model: the real lines around the finding, and a
      // flag when the model's quote is nowhere in the file it names.
      const excerpt = codeExcerpt(primaryFile?.content, primaryLine);
      const quoteChecks = validatedEvidence.map(e => quoteInFile(findFile(reviewedFiles, e.file)?.content, e.snippet));
      const quoteNotFound = quoteChecks.length > 0 && quoteChecks.every(found => found === false);

      validatedFindings.push({
        findingId,
        criterionId: f.criterionId,
        vulnerabilityClass: f.vulnerabilityClass as VulnerabilityClass,
        cwes: preciseCwes(Array.isArray(f.cwes) ? f.cwes.filter((c: any) => typeof c === "string") : []),
        primaryLocation: {
          file: f.primaryLocation.file,
          line: primaryLine
        },
        title: f.title,
        severity: f.severity,
        description: f.description,
        // Not required: a missing impact must not fail the whole check; the report falls back.
        ...(typeof f.impact === "string" && f.impact.trim() ? { impact: f.impact.trim() } : {}),
        ...(excerpt ? { codeExcerpt: excerpt } : {}),
        ...(quoteNotFound ? { quoteNotFound: true } : {}),
        suggestion: f.suggestion,
        evidence: validatedEvidence,
      });
    }

    // What the "can't tell" rests on: code that was not shown. Optional, and only kept for
    // NOT_VERIFIED on code the check applies to; a malformed list is ignored, never an error.
    const missingContext = parsed.verdict === "NOT_VERIFIED" && applicability !== "NOT_APPLICABLE" && Array.isArray(parsed.missingContext)
      ? parsed.missingContext.filter((m: unknown): m is string => typeof m === "string" && m.trim().length > 0).map((m: string) => m.trim()).slice(0, 4)
      : [];

    const rawResult: CheckpointResult = {
      checkpointId: spec.id,
      checkpointName: spec.name,
      verdict: parsed.verdict as CheckpointVerdict,
      applicability,
      confidence: parsed.confidence,
      summary: parsed.summary,
      findings: validatedFindings,
      ...(missingContext.length ? { missingContext } : {}),
      status: "completed",
      execution: {
        executionTimeMs: Math.round(performance.now() - startTime),
        llmDurationMs,
        model: this.model || providerName,
        timestamp: new Date().toISOString(),
        tokenUsage,
      },
    };

    return FindingGuardrail.applyGuardrails(rawResult, sanitizedPackage);
  }

  /**
   * Build a standardized error result when the checkpoint fails.
   */
  private buildErrorResult(
    spec: ReviewSpecification,
    providerName: string,
    startTime: number,
    message: string
  ): CheckpointResult {
    return {
      checkpointId: spec.id,
      checkpointName: spec.name,
      verdict: "NOT_VERIFIED",
      applicability: "UNKNOWN",
      confidence: 0,
      summary: `Checkpoint failed: ${message}`,
      findings: [],
      status: "error",
      error: message,
      execution: {
        executionTimeMs: Math.round(performance.now() - startTime),
        llmDurationMs: Math.round(performance.now() - startTime),
        model: this.model || providerName,
        timestamp: new Date().toISOString(),
      },
    };
  }
}
