import type { CheckpointResult, CheckpointFinding, CheckpointEvidence } from "../../services/CheckpointRunner.ts";
import type { AggregatedFinding } from "./types.ts";
import type { VulnerabilityClass } from "../types/VulnerabilityClass.ts";
import { BROAD_CWES, preciseCwes } from "../../services/FindingText.ts";

/** "cwe-209", "CWE-209", "209" -> "CWE-209" (or null). */
function normalizeCwe(raw: unknown): string | null {
  const m = String(raw ?? "").match(/(\d+)/);
  return m ? `CWE-${m[1]}` : null;
}

/** A CWE that names one kind of bug: the finding is that kind, whatever class the model picked. */
const CLASS_FROM_SPECIFIC_CWE: Record<string, string> = {
  "CWE-89": "SQL_INJECTION", "CWE-564": "SQL_INJECTION",
  "CWE-79": "XSS", "CWE-80": "XSS",
  "CWE-22": "PATH_TRAVERSAL", "CWE-23": "PATH_TRAVERSAL", "CWE-36": "PATH_TRAVERSAL",
  "CWE-918": "SSRF",
};

/** CWEs that say which class fits better when the model chose a catch-all class. */
const CLASS_FROM_CWE_FOR_CATCH_ALL: Record<string, string> = {
  "CWE-639": "AUTHORIZATION_FAILURE", "CWE-862": "AUTHORIZATION_FAILURE", "CWE-863": "AUTHORIZATION_FAILURE",
  "CWE-285": "AUTHORIZATION_FAILURE", "CWE-566": "AUTHORIZATION_FAILURE", "CWE-284": "AUTHORIZATION_FAILURE",
  "CWE-209": "INSECURE_CONFIGURATION", "CWE-215": "INSECURE_CONFIGURATION", "CWE-497": "INSECURE_CONFIGURATION",
  "CWE-942": "INSECURE_CONFIGURATION",
};
const CATCH_ALL_CLASSES = new Set(["BUSINESS_LOGIC_FLAW", "UNKNOWN", "INPUT_VALIDATION"]);

/**
 * Pick the class that matches the finding's own CWE ids. The model sometimes files an IDOR under
 * BUSINESS_LOGIC_FLAW or a stack-trace leak under AUTH_BYPASS; the CWE it gives is more precise.
 * Runs after the checkers' guardrails, so it changes only how the finding is labelled and grouped.
 */
export function classFromCwes(vulnerabilityClass: string, cwes: string[] | undefined): string {
  const ids = (cwes || []).map(normalizeCwe).filter((c): c is string => Boolean(c));
  for (const id of ids) {
    if (CLASS_FROM_SPECIFIC_CWE[id]) return CLASS_FROM_SPECIFIC_CWE[id];
  }
  if (CATCH_ALL_CLASSES.has(vulnerabilityClass)) {
    for (const id of ids) {
      if (CLASS_FROM_CWE_FOR_CATCH_ALL[id]) return CLASS_FROM_CWE_FOR_CATCH_ALL[id];
    }
  }
  return vulnerabilityClass;
}

/** The same found secret: same line, same kind, same ending. */
function sameSecret(a: CheckpointFinding, b: CheckpointFinding): boolean {
  return a.primaryLocation?.line === b.primaryLocation?.line
    && a.secret?.name === b.secret?.name
    && a.secret?.ending === b.secret?.ending;
}

export class FindingAggregator {
  
  /**
   * Deterministically aggregates raw checkpoint findings into a cohesive, deduplicated report.
   * @param results The raw output from all executed CheckpointRunners.
   */
  public aggregate(results: CheckpointResult[]): AggregatedFinding[] {
    const flattenedItems: { finding: CheckpointFinding; parentResult: CheckpointResult }[] = [];
    
    // 1. Flatten all findings
    for (const result of results) {
      if (!result.findings) continue; // Skip errors or empty
      for (const finding of result.findings) {
        const vulnerabilityClass = classFromCwes(finding.vulnerabilityClass, finding.cwes);
        flattenedItems.push({
          finding: vulnerabilityClass === finding.vulnerabilityClass
            ? finding
            : { ...finding, vulnerabilityClass: vulnerabilityClass as VulnerabilityClass },
          parentResult: result,
        });
      }
    }

    // Helper for Jaccard Similarity
    const computeSemanticSimilarity = (text1: string, text2: string): number => {
      const stopwords = new Set(["the", "is", "a", "in", "for", "this", "to", "and", "of", "on", "with", "as", "it", "by", "or", "an", "be", "are", "at", "from", "that", "which"]);
      const getWords = (text: string) => {
        const words = text.toLowerCase().match(/\b[a-z0-9_]+\b/g) || [];
        return new Set(words.filter(w => !stopwords.has(w)));
      };
      const set1 = getWords(text1);
      const set2 = getWords(text2);
      if (set1.size === 0 && set2.size === 0) return 1.0;
      if (set1.size === 0 || set2.size === 0) return 0.0;
      let intersectionCount = 0;
      for (const word of set1) {
        if (set2.has(word)) intersectionCount++;
      }
      return intersectionCount / (set1.size + set2.size - intersectionCount);
    };

    // 2. Group findings into deterministic clusters based on heuristics
    const clusters: { finding: CheckpointFinding; parentResult: CheckpointResult }[][] = [];

    for (const item of flattenedItems) {
      let matchedCluster = null;
      
      for (const cluster of clusters) {
        const canonical = cluster[0].finding;
        const f1 = canonical;
        const f2 = item.finding;

        const normalizeFile = (file?: string) => (file || "").replace(/^(\.\/|\/)/, "").trim();
        const f1File = normalizeFile(f1.primaryLocation?.file);
        const f2File = normalizeFile(f2.primaryLocation?.file);
        const isSameFile = f1File === f2File || !f1File || !f2File || f1File.endsWith(f2File) || f2File.endsWith(f1File);
        if (!isSameFile) continue;

        // Two different secrets the detector found are two problems, however close they sit
        // (their evidence would otherwise look alike). The detector's secret and the AI's
        // finding about the same line still merge below.
        if (f2.secret && cluster.some(c => c.finding.secret && !sameSecret(c.finding, f2))) continue;

        const f1Snippet = (f1.evidence?.[0]?.snippet || "").trim();
        const f2Snippet = (f2.evidence?.[0]?.snippet || "").trim();
        const hasIdenticalSnippet = f1Snippet.length > 5 && f2Snippet.length > 5 && (f1Snippet === f2Snippet || f1Snippet.includes(f2Snippet) || f2Snippet.includes(f1Snippet));

        const lineDiff = Math.abs(f1.primaryLocation.line - f2.primaryLocation.line);
        const isSameLine = lineDiff === 0;
        const isNearby = lineDiff <= 3;
        const isSameClass = f1.vulnerabilityClass === f2.vulnerabilityClass;

        // Specific CWE ids both findings name (broad ones like CWE-20 are ignored).
        const specificCwes = (f: CheckpointFinding) =>
          new Set((f.cwes || []).map(normalizeCwe).filter((c): c is string => Boolean(c) && !BROAD_CWES.has(c!)));
        const f1Cwes = specificCwes(f1);
        const f2Cwes = specificCwes(f2);
        const sharesSpecificCwe = [...f1Cwes].some(c => f2Cwes.has(c));
        // Two checkers reporting the same specific CWE within 2 lines are describing one problem
        // (e.g. a stack-trace leak reported by both the auth and the config check). One checker
        // reporting two findings did so on purpose, so those stay separate.
        const fromDifferentCheckers = cluster.every(c => c.parentResult.checkpointId !== item.parentResult.checkpointId);
        const sameProblemFromTwoCheckers = sharesSpecificCwe && lineDiff <= 2 && fromDifferentCheckers;
        // Two checkers quoting the same code on the same line, where one files it under a catch-all
        // class, are describing one problem even under different CWE ids (jwt.decode with no
        // signature check came back as BUSINESS_LOGIC_FLAW CWE-269 and as JWT_SECURITY CWE-347).
        // Two precise classes on one line are two problems (a hard-coded key inside jwt.sign is
        // SECRET_EXPOSURE and JWT_SECURITY), so those stay apart.
        const oneIsCatchAll = CATCH_ALL_CLASSES.has(f1.vulnerabilityClass) || CATCH_ALL_CLASSES.has(f2.vulnerabilityClass);
        const sameLineFromTwoCheckers = isSameLine && hasIdenticalSnippet && fromDifferentCheckers && oneIsCatchAll;

        // 1. SECRET_EXPOSURE specific deduplication
        if (f1.vulnerabilityClass === "SECRET_EXPOSURE" && f2.vulnerabilityClass === "SECRET_EXPOSURE") {
          if (isSameLine) {
            matchedCluster = cluster;
            break;
          }

          if (isNearby) {
            // Helper to extract secret variable name or string literals
            const extractSecretMeta = (f: CheckpointFinding) => {
              const snippet = f.evidence?.[0]?.snippet || "";
              const text = (f.title || "") + " " + (f.description || "") + " " + snippet;
              
              // Match variable name: const/let/var/key FOO = ... or "foo": ...
              const varMatch = snippet.match(/(?:const|let|var)\s+([a-zA-Z0-9_$]+)\s*=/i) ||
                               snippet.match(/["']?([a-zA-Z0-9_$]+)["']?\s*:\s*["']/i);
              const varName = varMatch ? varMatch[1].toLowerCase() : null;

              // Match string literals of length >= 6 (e.g. 'sk_live_123', 'supersecret', 'token_abc_123')
              const literals = snippet.match(/['"`]([a-zA-Z0-9_\-\.\/+=]{6,})['"`]/g) || [];
              const cleanedLiterals = literals.map(l => l.replace(/['"`]/g, "").trim());

              const isRedacted = /REDACTED/i.test(text) || snippet.includes("***REDACTED***") || /<REDACTED_[A-Z0-9_]+>/i.test(snippet);

              return { varName, cleanedLiterals, isRedacted, snippet };
            };

            const meta1 = extractSecretMeta(f1);
            const meta2 = extractSecretMeta(f2);

            // A) Exact identical evidence snippets
            if (hasIdenticalSnippet) {
              matchedCluster = cluster;
              break;
            }

            // B) Share the exact same underlying secret value (e.g. 'sk_live_...', 'token_abc_...')
            const sharesSecretValue = meta1.cleanedLiterals.length > 0 && 
              meta1.cleanedLiterals.some(lit => meta2.cleanedLiterals.includes(lit));
            if (sharesSecretValue) {
              matchedCluster = cluster;
              break;
            }

            // C) One finding is synthetic/redacted (from SensitiveDataSanitizer) and the other is an LLM finding on adjacent/nearby lines
            if (meta1.isRedacted || meta2.isRedacted) {
              // If both findings explicitly declare different variable names (e.g. DB_PASS vs JWT_SECRET), keep them separate
              const hasDifferingExplicitVars = meta1.varName && meta2.varName && meta1.varName !== meta2.varName;
              if (!hasDifferingExplicitVars) {
                matchedCluster = cluster;
                break;
              }
            }

            // D) Both findings refer to the exact same variable identifier on nearby lines (e.g. LLM line jitter)
            if (meta1.varName && meta2.varName && meta1.varName === meta2.varName) {
              matchedCluster = cluster;
              break;
            }
          }
          continue;
        }

        // 2. Same vulnerability class matching
        if (isSameClass) {
          if (isSameLine) {
            if (f1.vulnerabilityClass === "JWT_SECURITY") {
              // With CWE ids on both, they decide: same id = same problem (jwt.decode with no
              // signature check, CWE-347), different ids = different problems (CWE-347 vs no
              // expiry, CWE-613). Without them, fall back to whether each one is about expiry.
              const bothHaveCwes = f1Cwes.size > 0 && f2Cwes.size > 0;
              const f1IsExp = /expir/i.test(f1.title + ' ' + f1.description);
              const f2IsExp = /expir/i.test(f2.title + ' ' + f2.description);
              if (bothHaveCwes ? sharesSpecificCwe : f1IsExp === f2IsExp) {
                matchedCluster = cluster;
                break;
              }
            } else {
              matchedCluster = cluster;
              break;
            }
          } else if (hasIdenticalSnippet) {
            matchedCluster = cluster;
            break;
          } else if (isNearby && computeSemanticSimilarity(f1.description, f2.description) > 0.65) {
            matchedCluster = cluster;
            break;
          } else if (sameProblemFromTwoCheckers) {
            matchedCluster = cluster;
            break;
          }
          continue;
        }

        // 3. Different classes on the exact same line with shared CWEs, or the same specific CWE
        //    from two checkers within 2 lines
        const sameCwe = Boolean(f1.cwes?.length && f2.cwes?.length && f1.cwes.some(c => f2.cwes?.includes(c)));
        if ((isSameLine && sameCwe) || sameProblemFromTwoCheckers || sameLineFromTwoCheckers) {
          matchedCluster = cluster;
          break;
        }

        // 4. Compatible classes (INPUT_VALIDATION and SQL_INJECTION) with identical snippet on nearby lines (LLM jitter)
        const isInputValidationAndSqlInjection = 
          (f1.vulnerabilityClass === "INPUT_VALIDATION" && f2.vulnerabilityClass === "SQL_INJECTION") ||
          (f1.vulnerabilityClass === "SQL_INJECTION" && f2.vulnerabilityClass === "INPUT_VALIDATION");
        if (isNearby && isInputValidationAndSqlInjection && hasIdenticalSnippet) {
          matchedCluster = cluster;
          break;
        }
      }

      if (matchedCluster) {
        matchedCluster.push(item);
      } else {
        clusters.push([item]);
      }
    }

    const aggregated: AggregatedFinding[] = [];

    // 3. Process each group into a single AggregatedFinding
    for (const group of clusters) {
      // Find the highest confidence to select canonical description/suggestion
      // A precise class (JWT_SECURITY) names the problem better than a catch-all one
      // (BUSINESS_LOGIC_FLAW), so it wins first; then the most confident checker.
      const isCatchAll = (item: { finding: CheckpointFinding }) => CATCH_ALL_CLASSES.has(item.finding.vulnerabilityClass);
      let highestConfidenceFinding = group[0];
      // The detector's entry names the secret exactly, so it speaks for the group.
      const detected = group.find(item => item.finding.secret);
      for (const item of detected ? [] : group) {
        const best = highestConfidenceFinding;
        if (isCatchAll(best) !== isCatchAll(item)
          ? isCatchAll(best)
          : item.parentResult.confidence > best.parentResult.confidence) {
          highestConfidenceFinding = item;
        }
      }

      if (detected) highestConfidenceFinding = detected;
      const canonicalFinding = highestConfidenceFinding.finding;
      
      // The chosen finding's own CWE ids come first, so they name the merged problem.
      const cwes = new Set<string>(highestConfidenceFinding.finding.cwes || []);
      const contributingCheckpoints = new Set<string>();
      const uniqueEvidence = new Map<string, CheckpointEvidence>();
      
      let maxSeverity: "critical" | "warning" | "info" = "info";
      let maxConfidence = 0;

      for (const item of group) {
        const f = item.finding;
        const res = item.parentResult;
        
        // Track unique contributing checkpoints
        contributingCheckpoints.add(res.checkpointId);
        
        // Track max confidence
        if (res.confidence > maxConfidence) {
          maxConfidence = res.confidence;
        }

        // Track max severity (critical > warning > info)
        if (f.severity === "critical") {
          maxSeverity = "critical";
        } else if (f.severity === "warning" && maxSeverity !== "critical") {
          maxSeverity = "warning";
        }

        // Collect CWEs
        if (f.cwes && f.cwes.length > 0) {
          f.cwes.forEach(c => cwes.add(c));
        }

        // Deduplicate evidence based on file + line + snippet substring
        if (f.evidence) {
          for (const ev of f.evidence) {
            const evKey = `${ev.file}|${ev.line}|${ev.snippet.substring(0, 50)}`;
            if (!uniqueEvidence.has(evKey)) {
              uniqueEvidence.set(evKey, ev);
            }
          }
        }
      }

      aggregated.push({
        findingId: canonicalFinding.findingId,
        vulnerabilityClass: canonicalFinding.vulnerabilityClass,
        primaryLocation: canonicalFinding.primaryLocation,
        severity: maxSeverity,
        confidence: maxConfidence,
        cwes: preciseCwes(Array.from(cwes)),
        description: canonicalFinding.description,
        ...(canonicalFinding.impact ? { impact: canonicalFinding.impact } : {}),
        ...(canonicalFinding.codeExcerpt ? { codeExcerpt: canonicalFinding.codeExcerpt } : {}),
        ...(canonicalFinding.quoteNotFound ? { quoteNotFound: true } : {}),
        ...(canonicalFinding.secret ? { secret: canonicalFinding.secret } : {}),
        suggestion: canonicalFinding.suggestion,
        evidence: Array.from(uniqueEvidence.values()),
        contributingCheckpoints: Array.from(contributingCheckpoints),
      });
    }

    return aggregated;
  }
}
