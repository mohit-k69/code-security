import type { ReviewSpecification } from "./ReviewSpecification.ts";

export const InputValidationSpec: ReviewSpecification = {
  id: "SEC-INPUT-001",
  name: "Input Validation Review",
  version: "1.2",
  category: "input-validation",

  description:
    "Determines whether all untrusted user input is validated and safely handled " +
    "before it is processed by the application. Evaluates validation of required " +
    "fields, data types, formats, length limits, server-side enforcement, safe " +
    "handling of dangerous or unexpected input, file upload constraints, and " +
    "schema validation.",

  criteria: [
    // ────────────────────────────────────────────────────────────────
    // C1 — Input Validation
    // ────────────────────────────────────────────────────────────────
    {
      id: "INPUT-C1",
      name: "Input Validation",
      description:
        "Incoming user input must be validated for required fields, expected data types, " +
        "allowed values, valid formats, and length limits. Applications should employ " +
        "an 'allowlist' approach where possible, explicitly defining what input is valid.\n\n" +
        "PASS: Input fields are explicitly validated for presence, type, format, and " +
        "length limits before processing.\n" +
        "FAIL: Input validation explicitly relies on weak logic (e.g., flawed regex). " +
        "(Do not FAIL simply because validation is missing; use NOT_VERIFIED instead). " +
        "Direct extraction from `req.body`, `req.query`, or `req.params` alone is NOT a security FAIL. " +
        "Generic missing validation before a parameterized query must NOT be marked FAIL without a concrete dangerous sink. " +
        "Do not report application/business rules (e.g., an optional 'description' field being empty) as security vulnerabilities unless the code demonstrates concrete security impact.\n" +
        "NOT_VERIFIED: Validation is handled by a middleware or framework mechanism not visible in the provided context, or validation logic is simply absent from the partial snippet.",
    },

    {
      id: "INPUT-C2",
      name: "Input Sanitization",
      description:
        "Potentially dangerous user input must be safely handled (sanitized, encoded, " +
        "or escaped) before being stored or processed. Focus on whether the input is " +
        "prepared safely for its destination context. Note: Detailed XSS reviews are " +
        "covered in a dedicated checkpoint, but this checkpoint explicitly owns specific " +
        "backend injection reviews (such as SQL Injection, Path Traversal, or SSRF, where `SQL_INJECTION`, `PATH_TRAVERSAL`, and `SSRF` are allowed classes).\n\n" +
        "PASS: Input is safely sanitized, type-cast, or encoded before storage or " +
        "processing (e.g., using DOMPurify for rich text, stripping null bytes, or using `path.basename()` to prevent path traversal). " +
        "Parameterized/prepared SQL queries (e.g., using `?`, `$1`, or named parameters) " +
        "must NOT be marked FAIL, even if the DB library implementation is out of context, " +
        "unless the supplied code also demonstrates unsafe string interpolation/concatenation.\n" +
        "FAIL: Concrete evidence of raw user input being explicitly passed directly " +
        "to a dangerous sink or sensitive mechanism (e.g., via string interpolation or concatenation " +
        "into a SQL statement, directly to `fs.readFile` without directory traversal sanitization, or to an outbound HTTP request like `axios.get(url)` or `fetch(url)` enabling SSRF). Do not FAIL simply because sanitization logic is absent from a partial snippet.\n" +
        "NOT_VERIFIED: Sanitization happens in an external service, middleware, or " +
        "ORM layer not visible in the provided context, or is simply absent.",
    },

    // ────────────────────────────────────────────────────────────────
    // C3 — Server-side Validation
    // ────────────────────────────────────────────────────────────────
    {
      id: "INPUT-C3",
      name: "Server-side Validation",
      description:
        "Input validation must be enforced on the backend. Client-side validation " +
        "(e.g., HTML5 'required' attributes, React form validation libraries) is for " +
        "UX purposes only and is easily bypassed. Every API endpoint must independently " +
        "validate the input it receives.\n\n" +
        "PASS: The backend endpoint or server action independently validates the input.\n" +
        "FAIL: Explicit evidence that validation exists only on the frontend, while " +
        "the backend code explicitly processes the exact same raw data unsafely. " +
        "Do not FAIL simply because backend validation logic is absent.\n" +
        "NOT_VERIFIED: The backend code is not provided, or validation logic is absent.",
    },

    // ────────────────────────────────────────────────────────────────
    // C4 — Dangerous Input Handling
    // ────────────────────────────────────────────────────────────────
    {
      id: "INPUT-C4",
      name: "Dangerous Input Handling",
      description:
        "Malformed, oversized, unexpected, null, or invalid input must be safely " +
        "rejected before business logic executes. Applications must not crash or " +
        "enter undefined states when encountering bad input.\n\n" +
        "PASS: Unexpected input types (e.g., arrays instead of strings), null values, " +
        "or excessively large payloads are explicitly rejected or safely handled.\n" +
        "FAIL: Explicitly insecure handling of input that demonstrably causes a crash, " +
        "type confusion, undefined state, or allows XML External Entity (XXE) expansion (e.g., explicitly enabling entities in XML parsers). Do not FAIL simply because defensive " +
        "parsing logic is absent.\n" +
        "NOT_VERIFIED: Error handling and payload parsing are managed by the framework " +
        "or middleware out of context, or absent.",
    },

    // ────────────────────────────────────────────────────────────────
    // C5 — File Upload Validation
    // ────────────────────────────────────────────────────────────────
    {
      id: "INPUT-C5",
      name: "File Upload Validation",
      description:
        "If file uploads exist, uploaded files must be strictly validated. Validation " +
        "should include file type checking (MIME type and extension), strict size limits, " +
        "and potentially other security constraints (like safe storage paths or AV scanning).\n\n" +
        "PASS: Uploaded files have strict size limits enforced and file types are " +
        "verified (preferably beyond just trusting the extension).\n" +
        "FAIL: Explicit evidence of file upload logic that explicitly accepts all " +
        "file types or explicitly trusts client-provided MIME types. Do not FAIL " +
        "simply because file validation logic is absent from the snippet.\n" +
        "NOT_VERIFIED: The application has no file upload functionality, or the upload " +
        "logic is handled by a third-party service or absent.",
    },

    // ────────────────────────────────────────────────────────────────
    // C6 — Schema Validation
    // ────────────────────────────────────────────────────────────────
    {
      id: "INPUT-C6",
      name: "Schema Validation",
      description:
        "Incoming requests (especially JSON payloads) should be validated against a " +
        "defined request schema before reaching business logic. Using robust schema " +
        "validation libraries (e.g., Zod, Joi, JSON Schema, OpenAPI validators) provides " +
        "a defense-in-depth approach to input validation.\n\n" +
        "PASS: The endpoint validates the entire request payload against a strictly " +
        "defined schema.\n" +
        "FAIL: Explicit evidence of unsafe manual extraction of complex/nested payloads " +
        "that demonstrably causes logic flaws. Do not FAIL simply because schema " +
        "validation libraries are absent. Do not generate INFO/WARNING findings solely because optional defense-in-depth controls (such as full-object schema validation) are absent when the fields actually used are safely validated. Missing optional hardening should result in no finding or NOT_VERIFIED.\n" +
        "NOT_VERIFIED: Schema validation is enforced globally at the API Gateway or " +
        "framework level not visible in the context, or absent.",
    },
  ],

  promptInstruction:
    "### Rules\n" +
    "- If no file upload exists, INPUT-C5 is NOT_VERIFIED: mention it in the summary, not as a finding.\n" +
    "- Client-only validation without backend enforcement (INPUT-C3) is FAIL.\n" +
    "- An unhandled error or crash on malformed input is a robustness problem, not a security finding, unless it exposes internal details (stack traces, queries) or bypasses a check.\n" +
    "- When explicit defence logic is visible (for example a path traversal check like `startsWith(baseDir)`), that criterion is PASS.\n" +
    "- Location for SSRF: when user input reaches an outbound request (`axios.get(url)`, `axios.post(url)`, `fetch(url)`, `http.get(url)`, `request(url)`), point primaryLocation and evidence at the request call (`const response = await axios.get(url);`), never at the line that reads or assigns the input (`const url = req.query.url;`).\n" +
    "- Deduplication: once a specific injection (`SQL_INJECTION`, `PATH_TRAVERSAL`, `SSRF`) is found for an input or operation, report it exactly once and add no generic `INPUT_VALIDATION` finding for the same input or operation under any criterion.\n" +
    "\n" +
    "### Vulnerability class\n" +
    "For INPUT-C2 and INPUT-C4, use the specific class when there is concrete evidence of that attack (`SQL_INJECTION`, `PATH_TRAVERSAL`, `SSRF`). OS command injection uses the generic `INPUT_VALIDATION`.\n" +
    "\n" +
    "### Severity\n" +
    "- Unrestricted file uploads (INPUT-C5): almost always critical.\n" +
    "- Client-only validation (INPUT-C3): usually critical.",
};
