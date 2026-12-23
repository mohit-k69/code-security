import type { ReviewSpecification } from "./ReviewSpecification.ts";

export const SecretsManagementSpec: ReviewSpecification = {
  id: "SEC-SECRET-001",
  name: "Secrets Management Review",
  version: "1.1",
  category: "secrets-management",

  description:
    "Determines whether secrets (API keys, passwords, access tokens, database " +
    "credentials, certificates, signing keys, encryption keys, and other sensitive " +
    "credentials) are stored, transmitted, loaded, rotated, and protected securely " +
    "throughout the application.",

  criteria: [
    // ────────────────────────────────────────────────────────────────
    // C1 — Hardcoded Secrets
    // ────────────────────────────────────────────────────────────────
    {
      id: "SECRET-C1",
      name: "Hardcoded Secrets",
      description:
        "Secrets must never be hardcoded in source code or committed to version control. " +
        "This includes API keys, access tokens, database passwords, JWT secrets, " +
        "encryption keys, certificates, private keys, and inadvertently committed " +
        "files like .env or service-account.json.\n\n" +
        "PASS: Secrets are referenced via environment variables or secret managers, " +
        "not hardcoded in the codebase.\n" +
        "FAIL: A secret value (or a file containing secrets, like a .env file) is " +
        "hardcoded or checked into the repository.\n" +
        "NOT_VERIFIED: Not applicable as this can usually be verified directly from the code.",
    },

    // ────────────────────────────────────────────────────────────────
    // C2 — Secure Secret Storage
    // ────────────────────────────────────────────────────────────────
    {
      id: "SECRET-C2",
      name: "Secure Secret Storage",
      description:
        "Secrets must be loaded from secure configuration mechanisms (e.g., environment " +
        "variables, AWS Secrets Manager, HashiCorp Vault, Azure Key Vault) rather than " +
        "insecure locations. Configuration files (JSON, YAML, XML) must not contain " +
        "plaintext secrets.\n\n" +
        "PASS: Secrets are injected into the application at runtime via secure environments " +
        "(e.g., `process.env.VAR`) or fetched securely via a secrets manager.\n" +
        "FAIL: Secrets are stored in plaintext configuration files, custom encrypted " +
        "files with hardcoded keys, or use explicitly insecure hardcoded fallbacks (e.g., `process.env.SECRET || 'dev_secret'`). Fallbacks to other environment variables (e.g., `process.env.DB_PASS || process.env.FALLBACK_PASS`) are safe and must NOT be flagged as insecure fallbacks.\n" +
        "NOT_VERIFIED: The mechanism by which the environment variables or configuration " +
        "files are populated is external to the provided context.",
    },

    // ────────────────────────────────────────────────────────────────
    // C3 — Secret Exposure
    // ────────────────────────────────────────────────────────────────
    {
      id: "SECRET-C3",
      name: "Secret Exposure",
      description:
        "Secrets must never be exposed inadvertently to untrusted parties. They must " +
        "be excluded from application logs, error messages, API responses, client-side " +
        "code (e.g., React/Vue frontend bundles), and debug output.\n\n" +
        "PASS: Sensitive variables are explicitly masked or omitted before logging or " +
        "returning data to the client. Frontend code does not import backend secrets.\n" +
        "FAIL: Actual secrets or credentials (e.g., backend API keys, database passwords, " +
        "private keys, auth tokens, users' password hashes, process.env secrets) are logged (e.g., console.log(process.env)), " +
        "included in stack traces, returned directly in API payloads, or embedded in client-side " +
        "JavaScript bundles. Do NOT flag ordinary application/personal data (e.g., names, emails, " +
        "SSNs, financial records) or database queries selecting personal columns (e.g., `ssn`, `email`) " +
        "as SECRET_EXPOSURE under this criterion.\n" +
        "NOT_VERIFIED: Logging or response serialization mechanisms are managed globally " +
        "by frameworks not visible in the context.",
    },

    // ────────────────────────────────────────────────────────────────
    // C4 — Secret Lifecycle
    // ────────────────────────────────────────────────────────────────
    {
      id: "SECRET-C4",
      name: "Secret Lifecycle",
      description:
        "Secrets should be handled safely throughout their lifecycle. Applications " +
        "should prefer temporary, short-lived credentials over long-lived static keys. " +
        "Tokens must have appropriate expiration times, and mechanisms should exist " +
        "to rotate or revoke compromised secrets.\n\n" +
        "PASS: The application uses short-lived tokens (e.g., JWTs with short expires), " +
        "assumes temporary roles (e.g., AWS STS), or implements mechanisms to rotate keys.\n" +
        "FAIL: The application relies entirely on long-lived, non-expiring tokens where " +
        "short-lived alternatives are supported, or hardcodes assumptions that prevent " +
        "secret rotation (e.g., immutable secret IDs).\n" +
        "NOT_VERIFIED: Secret lifecycle management (rotation schedules, token policies) " +
        "is handled by an external Identity Provider or Secrets Manager out of context.",
    },

    // ────────────────────────────────────────────────────────────────
    // C5 — Least Privilege Credentials
    // ────────────────────────────────────────────────────────────────
    {
      id: "SECRET-C5",
      name: "Least Privilege Credentials",
      description:
        "Applications must use credentials that possess only the minimum permissions " +
        "necessary to perform their intended function. For example, an application " +
        "that only reads data should use a read-only database user or a read-only API token.\n\n" +
        "PASS: Credentials requested or used are scoped to specific, limited permissions " +
        "(e.g., specific scopes in an OAuth token, restricted DB roles).\n" +
        "FAIL: The application requests or uses highly privileged credentials (e.g., " +
        "root database users, full-access cloud IAM roles, unscoped API tokens) for " +
        "routine operations.\n" +
        "NOT_VERIFIED: The actual permissions assigned to the credentials are defined " +
        "in infrastructure-as-code or cloud consoles not visible in the provided files.",
    },

    // ────────────────────────────────────────────────────────────────
    // C6 — Secure Secret Usage
    // ────────────────────────────────────────────────────────────────
    {
      id: "SECRET-C6",
      name: "Secure Secret Usage",
      description:
        "Secrets must be used only where strictly necessary and must not be unnecessarily " +
        "copied, cached, serialized, or persisted to disk. Secrets should reside in " +
        "memory only for as long as they are actively needed.\n\n" +
        "PASS: Secrets are used directly for authentication/encryption and are not " +
        "assigned to long-lived global states, written to temporary files, or cached " +
        "insecurely.\n" +
        "FAIL: Secrets are written to disk (e.g., saving a token to a temp file for another " +
        "process), serialized into cache systems (e.g., Redis) in plaintext, or held " +
        "unnecessarily in global application state.\n" +
        "NOT_VERIFIED: The runtime memory management or caching infrastructure is external " +
        "to the provided context.",
    },
  ],

  promptInstruction:
    "### Rules\n" +
    "- Location: each finding's primaryLocation is the exact line holding that secret. Secrets on different lines are separate findings with different lines; never reuse one finding's location for another. A finding's evidence lines match its primaryLocation.\n" +
    "- Redaction: never reveal a secret value in any field. Name its type only ('AWS access key', 'JWT secret', 'database password') and redact it in evidence (`const key = '***REDACTED***';` or `const key = 'sk_live_...'`). Revealing a secret is a severe violation of this platform's rules.\n" +
    "- Connection URIs with embedded credentials (`mongodb://`, `mongodb+srv://`, `postgres://`, `postgresql://`, `mysql://`, `redis://`) are SECRET_EXPOSURE when the credentials look real, whatever the password's strength.\n" +
    "- Only real secrets and credentials count: API keys, access tokens, private keys, signing keys, raw secret keys, database credentials, users' password hashes. Personal or sensitive application data (names, emails, SSNs, phone numbers, addresses, financial records, queries returning columns like `ssn` or `email`) is not SECRET_EXPOSURE.\n" +
    "- A password hash returned to a client (in an API response, a client bundle or an error message) or written to a log is credential exposure: SECRET-C3, FAIL. Selecting it on the server to compare a login password is normal use, not a finding.\n" +
    "\n" +
    "### Synthetic credentials: never report\n" +
    "- Values containing a dummy marker: EXAMPLE, FAKE, MOCK, DUMMY, PLACEHOLDER, TEST-ONLY, DO-NOT-USE, TRUNCATED, (truncated), ***REDACTED***. This holds inside a real-looking value too (AWS keys ending in EXAMPLE or EXAMPLEKEY, such as AKIAIOSFODNN7EXAMPLE) and after a pre-processor's redaction (`<REDACTED_CLOUD_CREDENTIAL_EXAMPLE>`: the `_EXAMPLE` suffix marks it synthetic).\n" +
    "- Values with an ellipsis `...` or the word (truncated), even when the rest looks like real base64 or a private key.\n" +
    "- Obvious sequential or structural dummies: `1234567890`, `abcdef`, `changeme`, `password123`, `your-api-key`.\n" +
    "- These exceptions apply to connection URIs too.\n" +
    "\n" +
    "### Vulnerability class\n" +
    "Every finding from this check is `SECRET_EXPOSURE`. Never use `JWT_SECURITY`, `AUTH_BYPASS` or any other class.\n" +
    "\n" +
    "### Not in scope (owned by another check)\n" +
    "- JWT lifecycle and validation, such as trusting `jwt.decode` without verification: SEC-SESSION-001.\n" +
    "\n" +
    "### Severity\n" +
    "- Hard-coded secrets (SECRET-C1), secrets exposed through logs or API responses (SECRET-C3) and plaintext secrets in config files (SECRET-C2): critical.\n" +
    "- Over-privileged credentials (SECRET-C5): critical when the code exposes or misuses them, otherwise warning.\n" +
    "- Missing secret rotation or very long-lived tokens (SECRET-C4): warning.",
};
