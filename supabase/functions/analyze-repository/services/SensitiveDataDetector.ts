import { ContextPackage } from "./types.ts";
import { PatternRegistry } from "./PatternRegistry.ts";
import { fakeSecretReason, notASecret } from "./SecretTriage.ts";
import { identifySecret, type SecretIdentity } from "./SecretNames.ts";

export interface SecretFinding {
  id: string;
  file: string;
  line: number; // 1-indexed
  category: string;
  pattern: string;
  /** PatternRegistry id of the pattern that matched. */
  patternId?: string;
  matchedValue: string;
  startColumn: number; // 1-indexed
  endColumn: number; // 1-indexed
  /**
   * Set when the value is obviously made up (an example, a test fixture, a regex
   * describing a key). It is still redacted before the AI sees the code, but it is
   * left out of the report. See SecretTriage.
   */
  notReported?: string;
  /**
   * A line of a private key's body: hidden like the key's first line, and reported
   * only once, as part of the finding with this id.
   */
  partOf?: string;
  /** What the secret is and whose, for the report. Never holds the value itself. */
  identity?: SecretIdentity;
}

/** Longest private key body the detector follows past its BEGIN line. */
const MAX_KEY_BODY_LINES = 200;
/** A run of a key body's base64 on one line. */
const KEY_BODY_RUN = /[A-Za-z0-9+/=]{16,}/;

export interface SecretDetectionReport {
  findings: SecretFinding[];
}

export interface DetectionResult {
  contextPackage: ContextPackage;
  secretDetectionReport: SecretDetectionReport;
}

export interface SecretScanner {
  detect(contextPackage: ContextPackage): DetectionResult;
}

export class SensitiveDataDetector implements SecretScanner {
  private registry: PatternRegistry;

  constructor(registry: PatternRegistry) {
    this.registry = registry;
  }

  public detect(contextPackage: ContextPackage): DetectionResult {
    const patterns = this.registry.getEnabledPatterns();
    const findings: SecretFinding[] = [];

    // Utility to scan a single file's content
    const scanContent = (filePath: string, content: string) => {
      const lines = content.split('\n');
      const filePatterns = patterns.filter((pattern) => !pattern.appliesTo || pattern.appliesTo(filePath));
      
      // Body lines of a private key found on an earlier line: line index -> the part to hide.
      const keyBodies = new Map<number, { start: number; value: string; partOf: string }>();

      lines.forEach((lineText, lineIndex) => {
        const currentLineNumber = lineIndex + 1; // 1-indexed
        const lineFindings: SecretFinding[] = [];

        // A private key's body comes first, so nothing else claims part of it.
        const body = keyBodies.get(lineIndex);
        if (body) {
          lineFindings.push({
            id: crypto.randomUUID(),
            file: filePath,
            line: currentLineNumber,
            category: "Private Keys",
            pattern: "Private Key",
            patternId: "private-key",
            matchedValue: body.value,
            startColumn: body.start + 1,
            endColumn: body.start + body.value.length,
            partOf: body.partOf,
          });
        }

        for (const pattern of filePatterns) {
          // Reset the global regex index before scanning a new line
          pattern.regex.lastIndex = 0;
          let match;

          while ((match = pattern.regex.exec(lineText)) !== null) {
            if (match[0].length === 0) { pattern.regex.lastIndex++; continue; }
            const nearbyText = lines.slice(Math.max(0, lineIndex - 6), lineIndex + 7).join("\n");
            if (pattern.accept && !pattern.accept(match[0], { lineText, startIndex: match.index, nearbyText })) continue;

            // Generate a secure UUID for the finding
            const findingId = crypto.randomUUID();

            const triageInput = {
              patternId: pattern.id,
              matchedValue: match[0],
              lineText,
              startIndex: match.index,
              nextLine: lines[lineIndex + 1],
              nextLines: lines.slice(lineIndex + 1, lineIndex + 4),
              nearbyText,
            };
            // A label, a path or a rule's pattern after "password =": not a value at all.
            if (notASecret(triageInput)) continue;
            const notReported = fakeSecretReason(triageInput);
            lineFindings.push({
              id: findingId,
              file: filePath,
              line: currentLineNumber,
              category: pattern.category,
              pattern: pattern.name,
              patternId: pattern.id,
              matchedValue: match[0],
              startColumn: match.index + 1, // 1-indexed
              endColumn: match.index + match[0].length, // 1-indexed
              ...(notReported ? { notReported } : {}),
              identity: identifySecret(pattern.id, match[0], lineText, match.index, lines.slice(Math.max(0, lineIndex - 40), lineIndex)),
            });
          }
        }

        // Filter out overlapping findings on the exact same line span (favor earlier/more specific patterns)
        const nonOverlapping: SecretFinding[] = [];
        for (const finding of lineFindings) {
          const overlaps = nonOverlapping.some(existing =>
            (finding.startColumn < existing.endColumn && finding.endColumn > existing.startColumn)
          );
          if (!overlaps) {
            nonOverlapping.push(finding);
          }
        }

        // A private key whose body is on the lines below: hide those lines too.
        for (const finding of nonOverlapping) {
          if (finding.patternId === "private-key" && !finding.partOf && !finding.notReported && !/-----END /.test(finding.matchedValue)) {
            markKeyBody(lines, lineIndex, finding.id, keyBodies);
          }
        }

        findings.push(...nonOverlapping);
      });
    };

    const scannedPaths = new Set<string>();

    // 1. Scan Changed Files
    for (const file of contextPackage.changedFiles) {
      // Edge Case: Deleted files (without content) -> Ignore
      if (!file.deleted && file.content && !scannedPaths.has(file.path)) {
        scanContent(file.path, file.content);
        scannedPaths.add(file.path);
      }
    }

    // 2. Scan Dependencies
    for (const file of contextPackage.dependencies) {
      if (file.content && !scannedPaths.has(file.path)) {
        scanContent(file.path, file.content);
        scannedPaths.add(file.path);
      }
    }

    // 3. Scan Full Repository Files
    if (contextPackage.fullRepositoryFiles) {
      for (const file of contextPackage.fullRepositoryFiles) {
        if (!file.deleted && file.content && !scannedPaths.has(file.path)) {
          scanContent(file.path, file.content);
          scannedPaths.add(file.path);
        }
      }
    }

    return {
      contextPackage: contextPackage, // Original Context Package remains unchanged
      secretDetectionReport: {
        findings
      }
    };
  }
}

/**
 * Records the body lines of a private key that starts on line `headerIndex`: every
 * line up to the END marker that holds a run of base64 (in a .pem file, or code that
 * builds the key from quoted lines). Header lines such as "Version:" and a blank line
 * before the body (PGP) are passed over. Stops at the first line that is neither.
 */
function markKeyBody(
  lines: string[],
  headerIndex: number,
  partOf: string,
  keyBodies: Map<number, { start: number; value: string; partOf: string }>,
): void {
  let seenBody = false;
  const last = Math.min(lines.length - 1, headerIndex + MAX_KEY_BODY_LINES);
  for (let i = headerIndex + 1; i <= last; i++) {
    const text = lines[i];
    if (/-----END /.test(text)) return;
    const run = KEY_BODY_RUN.exec(text);
    if (run) {
      keyBodies.set(i, { start: run.index, value: run[0], partOf });
      seenBody = true;
      continue;
    }
    if (!seenBody && (!text.trim() || /^\s*["'`]?[A-Za-z-]+: /.test(text))) continue;
    return;
  }
}
