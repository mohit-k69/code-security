import { isEnvFile } from "./ReviewFiles.ts";

export interface DetectionPattern {
  id: string;
  name: string;
  category: string;
  regex: RegExp;
  description: string;
  examples: string[];
  enabled: boolean;
  /** Only scan files this returns true for. Omit to scan every file. */
  appliesTo?: (path: string) => boolean;
}

export class PatternRegistry {
  public readonly version: string = "1.0";

  // High precision patterns to minimize false positives
  private readonly patterns: DetectionPattern[] = [
    {
      id: "aws-access-key",
      name: "AWS Access Key ID",
      category: "Cloud Credentials",
      regex: /(A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}/g,
      description: "Detects standard AWS Access Key IDs.",
      examples: ["AKIAIOSFODNN7EXAMPLE"],
      enabled: true,
    },
    {
      id: "aws-secret-access-key",
      name: "AWS Secret Access Key",
      category: "Cloud Credentials",
      // Requires exactly 40 base64 chars, and at least one non-hex char to avoid matching git hashes.
      // The lookahead checks the 40 chars first and reads the rest of the line only when they are all
      // hex: the same matches as (?=.*[g-zG-Z/+]), which took ~40 s on one long minified line.
      regex: /(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+=]{0,39}[g-zG-Z/+]|[A-Za-z0-9/+=]{40}.*[g-zG-Z/+])[A-Za-z0-9/+=]{40}(?![A-Za-z0-9/+=])/g,
      description: "Detects standard AWS Secret Access Keys.",
      examples: ["wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"],
      enabled: true,
    },
    {
      id: "github-pat",
      name: "GitHub Personal Access Token",
      category: "Authentication Tokens",
      regex: /ghp_[a-zA-Z0-9]{36}/g,
      description: "Detects standard GitHub Personal Access Tokens.",
      examples: ["ghp_16C7e42k292c1cd5EXAMPLE"],
      enabled: true,
    },
    {
      id: "stripe-secret-key",
      name: "Stripe Secret Key",
      category: "API Keys",
      regex: /sk_(live|test)_[0-9a-zA-Z_\-]{14,}/g,
      description: "Detects Stripe Secret Keys.",
      examples: ["sk_live_1234567890abcdefghijklmn", "sk_live_TEST_SECRET_123456789"],
      enabled: true,
    },
    {
      id: "generic-api-key",
      name: "Hardcoded API Key",
      category: "API Keys",
      regex: /(?<=(?:api_key|apikey|api-key|secret_key|secretkey|secret-key|auth_token|access_token|private_token)\s*[:=]\s*["'])(?:[a-zA-Z0-9_\-\.]{16,})(?=["'])/gi,
      description: "Detects explicitly assigned hardcoded API keys and credentials.",
      examples: ['const API_KEY = "sk_live_TEST_SECRET_123456789"'],
      enabled: true,
    },
    {
      id: "rsa-private-key",
      name: "RSA Private Key",
      category: "Private Keys",
      regex: /-----BEGIN RSA PRIVATE KEY-----/g,
      description: "Detects the header of an RSA Private Key block.",
      examples: ["-----BEGIN RSA PRIVATE KEY-----"],
      enabled: true,
    },
    {
      id: "generic-db-uri-password",
      name: "Database URI with Password",
      category: "Database Credentials",
      // Matches standard connection strings (e.g., postgres://user:password@host...)
      // Precision favored: must have the exact URL structure
      regex: /(?:postgres|mysql|mongodb|redis|amqp|postgresql):\/\/[^:\s]+:([^@\s]+)@[^\s]+/g,
      description: "Detects embedded passwords in database connection URIs.",
      examples: ["postgres://admin:secret123@localhost:5432/db"],
      enabled: true,
    },
    {
      id: "env-bearer-token",
      name: "Generic Bearer Token",
      category: "Authentication Tokens",
      regex: /Bearer\s+[a-zA-Z0-9\-\._~+/]+=*/g,
      description: "Detects Bearer authorization tokens.",
      examples: ["Bearer eyJhbGciOiJIUzI1NiIsIn..."],
      enabled: true,
    },
    {
      id: "env-file-secret",
      name: "Secret in .env File",
      category: "Environment Secrets",
      // NAME=value lines whose name says secret. .env files only: in code the same
      // shape is usually `KEY = process.env.KEY`, which is not a secret. Placeholder
      // values (your-key-here, xxx, changeme, <...>) and local addresses are skipped.
      regex: /(?<=^\s*(?:export\s+)?[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|SERVICE_ROLE|CREDENTIALS?|DATABASE_URL|DB_URL|DSN)[A-Za-z0-9_]*\s*=\s*["']?)(?![^\s"'#]*(?:your|xxx|change_?me|replace|placeholder|example|dummy|sample|localhost|127\.0\.0\.1|<|\$\{))[^\s"'#]{8,}/gi,
      description: "Detects secret values written in committed .env files.",
      examples: ["OPENAI_API_KEY=sk-proj-abc123...", "SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOi..."],
      enabled: true,
      appliesTo: isEnvFile,
    },
    {
      id: "npm-auth-token",
      name: "npm Registry Token",
      category: "Authentication Tokens",
      regex: /(?<=_authToken\s*=\s*)(?![$<])[^\s"'<>]{8,}/g,
      // Skips ${VAR} references and <REDACTED_...> placeholders, so a redacted file scans clean.
      description: "Detects npm registry auth tokens, usually in .npmrc.",
      examples: ["//registry.npmjs.org/:_authToken=npm_abc123..."],
      enabled: true,
    }
  ];

  /**
   * Exposes only the enabled patterns.
   * The detector must not know how or where patterns are stored.
   */
  public getEnabledPatterns(): DetectionPattern[] {
    return this.patterns.filter(p => p.enabled);
  }
}
