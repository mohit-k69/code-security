import { VulnerabilityClass } from "../types/VulnerabilityClass.ts";
import type { Location, CheckpointEvidence } from "../../services/CheckpointRunner.ts";
import type { SecretIdentity } from "../../services/SecretNames.ts";

export interface AggregatedFinding {
  /** The deterministic hash grouping these findings */
  findingId: string;
  
  /** The standardized taxonomy class (e.g., "XSS") */
  vulnerabilityClass: VulnerabilityClass;
  
  /** The root cause location */
  primaryLocation: Location;
  
  /** The highest severity reported by any contributing checkpoint */
  severity: "critical" | "warning" | "info";
  
  /** The highest confidence reported by any contributing checkpoint */
  confidence: number;
  
  /** All unique CWEs reported */
  cwes: string[];
  
  /** The canonical description (drawn from the highest-confidence finding) */
  description: string;
  
  /** What could happen if exploited (drawn from the highest-confidence finding), when the model gave one */
  impact?: string;

  /** Real file lines around the finding (from the highest-confidence finding) */
  codeExcerpt?: string;

  /** True when the highest-confidence finding's quoted code was not found in its file */
  quoteNotFound?: boolean;

  /** For a secret the detector found: which secret it is and whose (never the value) */
  secret?: SecretIdentity;

  /** The canonical actionable fix (drawn from the highest-confidence finding) */
  suggestion: string;
  
  /** The union of all deduplicated evidence traces */
  evidence: CheckpointEvidence[];
  
  /** 
   * Lineage: Which checkpoints contributed to this merged finding?
   * e.g., ["SEC-AUTH-001", "SEC-CONFIG-001"]
   */
  contributingCheckpoints: string[];
}
