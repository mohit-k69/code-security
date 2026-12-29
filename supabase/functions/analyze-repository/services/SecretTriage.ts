// ─── Secret Triage ───────────────────────────────────────────────
// Decides whether a detector match is an obviously made-up value (an example
// in docs, a test fixture, a regex that describes a key) rather than a real
// secret. Such matches are still redacted before any AI sees the code; they
// are only left out of the report.
//
// The decision looks at the value, never at the file's folder: a real key
// pasted into a test file leaks just as badly, so it is still reported.

import { jwtPayload, variableBefore } from "./SecretNames.ts";

/** Words that only appear in made-up values. Matched case-insensitively. */
const MARKERS = [
  "example", "fake", "mock", "dummy", "placeholder", "sample", "test", "bogus", "invalid",
  "expired", "changeme", "change_me", "change-me", "replace", "redacted", "your_", "your-",
  "yourkey", "xxxx", "notreal", "not_real", "not-a-real", "do-not-use", "donotuse",
];

/** Keys that vendors publish in their own docs, so they never work. */
const PUBLISHED_EXAMPLE_KEYS = new Set([
  "sk_test_4eC39HqLyjWDarjtT1zdp7dc", // Stripe's documentation test key
  "110201543:" + "AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw", // Telegram's Bot API docs (in two parts, so it is no key-shaped literal)
  // The Azure Storage emulator's fixed key (Azurite, account devstoreaccount1), published by Microsoft.
  "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/" + "K1SZFPTOtr/KBHBeksoGMGw==",
]);

/** Templating and elision: the real value is somewhere else, or was cut short. */
const NOT_A_VALUE = ["${", "{{", "<", "%s", "...", "\u2026", "\u2022", "***"];

/** Runs that no generator produces. */
const SEQUENCES = ["0123456", "123456", "234567", "345678", "456789", "abcdef", "bcdefg", "qwerty", "asdfgh"];

/** Prefixes that name the kind of key; the rest is the key itself. */
const VENDOR_PREFIX =
  /^(?:(?:sk|pk|rk)_(?:live|test)_|sk-(?:proj|svcacct|admin|None)-|sk-ant-[a-z]+\d*-|sk-or-v1-|sk-ant-|github_pat_|gh[pousr]_|gl(?:pat|dt|rt|ptt|oas|cbt|ft|imt|agent|soat|ffct)-|pypi-|do[por]_v1_|shp(?:at|ca|pa|ss)_|xoxe\.xox[bp]-|xox[bpaorse]-|xapp-|SG\.|re_|key-|npm_|sbp_(?:v0_)?|sb_secret_|whsec_|gsk_|hf_|r8_|sk-|AKIA|ASIA|AIza)/i;

/** Hosts that only exist on a developer's machine or in docs. */
const LOCAL_OR_DOC_HOST =
  /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|host|hostname|server|your[-_]?host|[\w.-]+\.(?:local|localhost|test|example|invalid)|(?:[\w-]+\.)?example\.(?:com|org|net))$/i;

/** Passwords that only ever appear in defaults and docs. */
const DEFAULT_PASSWORDS = new Set([
  "pass", "password", "passwd", "secret", "postgres", "root", "admin", "user", "mysql", "redis",
  "guest", "changeme", "pwd", "pw", "test", "example", "default",
]);

/** Patterns whose matches are free-form tokens, where English words mean "not a key". */
const TOKEN_PATTERNS = new Set(["env-bearer-token", "generic-api-key", "npm-auth-token"]);

/** Patterns that match a value by the name it is assigned to. */
const NAMED_PATTERNS = new Set(["hardcoded-password", "hardcoded-secret", "config-file-secret"]);

/**
 * Names that hold a setting about a secret, not the secret: secretName, passwordRegex,
 * PASSWORD_FIELD, secretArn, passwordResetUrl, passwordLabel...
 */
const SETTING_NAME =
  /(?:[a-z0-9]|_)(?:regexp?|pattern|rules?|label|placeholder|hint|message|msg|text|title|error|field|name|id|arn|ref|path|file|url|uri|endpoint|route|version|type|length|count|policy|prompt|selector|header|prefix|env|var|column|param|input|key_?id|hash|hashed|digest|salt)$/i;

export interface TriageInput {
  patternId: string;
  matchedValue: string;
  /** The whole line the match is on, and where the match starts (0-indexed). */
  lineText: string;
  startIndex: number;
  /** The line after it, when there is one: a private key's body starts there. */
  nextLine?: string;
  /** Up to 3 lines after it (a PGP key's body can start after a "Version:" line). */
  nextLines?: string[];
  /** The lines around it, to tell a Firebase web config apart from other Google keys. */
  nearbyText?: string;
}

/**
 * Returns why the match is an obviously made-up value, or null when it may be a
 * real secret and must be reported.
 */
export function fakeSecretReason(input: TriageInput): string | null {
  const { patternId, matchedValue, lineText, startIndex } = input;

  if (insideRegexLiteral(lineText, startIndex, matchedValue.length)) {
    return "part of a search pattern, not a value";
  }

  if (PUBLISHED_EXAMPLE_KEYS.has(matchedValue)) return "key published in vendor docs";

  if (patternId === "aws-secret-access-key" && looksLikePath(matchedValue, lineText.slice(startIndex + matchedValue.length))) {
    return "file path, not a key";
  }

  if (patternId === "private-key") {
    // The key's body: escaped on the same line (JSON), or on the lines below.
    const header = /^-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/.exec(matchedValue)?.[0] ?? "";
    const following = input.nextLines ?? (input.nextLine !== undefined ? [input.nextLine] : []);
    const after = [matchedValue.slice(header.length) + lineText.slice(startIndex + matchedValue.length), ...following].join("\n");
    return /^(?:\\[nr]|\s|["'`+,]|[A-Za-z-]+: [^\n]*\n)*[A-Za-z0-9+/=]{40,}/.test(after) ? null : "key header with no key";
  }

  if (patternId === "supabase-service-role-key") {
    const payload = jwtPayload(matchedValue);
    if (payload?.iss === "supabase-demo") return "Supabase's published local development key";
    const ref = typeof payload?.ref === "string" ? payload.ref : "";
    return ref ? madeUpReason(ref) : null;
  }

  if (patternId === "google-api-key" && isFirebaseWebKey(lineText, startIndex, input.nearbyText ?? lineText)) {
    return "public Firebase web key (meant to be in app code)";
  }

  if (patternId === "generic-db-uri-password") {
    const uri = /:\/\/[^:\s/@]*:([^@\s]+)@([^\s/:?#"'`]+)/.exec(matchedValue);
    if (uri) {
      const [, password, host] = uri;
      const reason = madeUpReason(password);
      if (reason) return reason;
      if (LOCAL_OR_DOC_HOST.test(host)) return "local or example database address";
      if (DEFAULT_PASSWORDS.has(password.toLowerCase()) && isCommentLine(lineText)) {
        return "default password in a comment";
      }
    }
    return null;
  }

  if (patternId === "url-password") {
    const host = /^@([^\s/:?#"'`<>]+)/.exec(lineText.slice(startIndex + matchedValue.length))?.[1] ?? "";
    const reason = madeUpReason(matchedValue);
    if (reason) return reason;
    if (LOCAL_OR_DOC_HOST.test(host)) return "local or example address";
    if (/^[A-Z][A-Z0-9_]*$/.test(matchedValue)) return "a placeholder name (TOKEN, PASSWORD)";
    if (isWordAndCount(matchedValue)) return "a word and counting digits (key_1234)";
    // https://username:password@github.com, https://oauth2:token@gitlab.com: a README's stand-in.
    if (/^(?:password|passwd|pass|pwd|secret|token|access[_-]?token|api[_-]?key|apikey|key|pat|my_?(?:password|token))$/i.test(matchedValue)) {
      return "a placeholder word (password, token)";
    }
    if (DEFAULT_PASSWORDS.has(matchedValue.toLowerCase()) && isCommentLine(lineText)) return "default password in a comment";
    return null;
  }

  const body = matchedValue.replace(/^Bearer\s+/i, "").replace(VENDOR_PREFIX, "");
  const reason = madeUpReason(body);
  if (reason) return reason;

  if (TOKEN_PATTERNS.has(patternId) && looksLikeWords(body)) return "words, not a key";
  return null;
}

/**
 * For the patterns that find a value by its name (password = "…", clientSecret: "…"):
 * why the value is no secret at all, or null. Such a match is dropped, not hidden, so
 * code the review needs stays as written: a password rule's pattern, a label, a path.
 */
export function notASecret(input: TriageInput): string | null {
  const { patternId, matchedValue, lineText, startIndex } = input;
  if (!NAMED_PATTERNS.has(patternId)) return null;
  const name = variableBefore(lineText, startIndex) ?? "";
  if (SETTING_NAME.test(name)) return "a setting's name or format";
  if (/^(?:[./~]|[a-z][a-z0-9+.-]*:\/\/)|:\/\//i.test(matchedValue)) return "a path or address";
  if (/^arn:/i.test(matchedValue)) return "a resource name";
  if (/^\^|\(\?[=!:<]|\\[dwsb]|\[[^\]]*-[^\]]*\]|\{\d+,?\d*\}/.test(matchedValue)) return "a pattern";
  if (looksLikeWords(matchedValue)) return "words";
  if (patternId === "config-file-secret") {
    // A config file's other settings about secrets: lifetimes, sizes, encrypted values.
    if (/^\d+(?:\.\d+)?(?:ms|[smhdwy])?,?$/i.test(matchedValue)) return "a number or duration";
    if (/^ENC[([]/.test(matchedValue)) return "an encrypted value";
    if (/^\d+(?:\.\d+){1,3}(?:[-+.][\w.]+)?$/.test(matchedValue)) return "a version";
    // projects/my-app/secrets/api-pat/versions/1: where a secret is kept, not the secret.
    if (/^[a-z0-9_.-]+(?:\/[a-z0-9_.-]+){2,}\/?$/.test(matchedValue)) return "a resource path";
    // label=TOKEN, or name(arg): a format or markup, with no digit a key would carry.
    if (/[=(),]/.test(matchedValue) && !/\d/.test(matchedValue)) return "a format or markup";
    // OpenSSL-style sources: env:VAR and file:path say where the secret is; pass:<word> is a sample.
    if (/^(?:env|file|fd):/i.test(matchedValue)) return "a reference to where it is kept";
    if (/^pass:/i.test(matchedValue) && looksLikeWords(matchedValue.slice(5))) return "words";
    // ConstructServiceAccountName: a name in CamelCase words.
    if (/^(?:[A-Z][a-z]+){3,}$/.test(matchedValue)) return "words";
  }
  return null;
}

/** Marker words, templating and obvious sequences. */
function madeUpReason(value: string): string | null {
  const lower = value.toLowerCase();
  const marker = MARKERS.find((m) => lower.includes(m));
  if (marker) return `contains "${marker.replace(/[_-]$/, "")}"`;
  if (NOT_A_VALUE.some((m) => value.includes(m))) return "template or shortened value";
  if (SEQUENCES.some((s) => lower.includes(s))) return "obvious sequence";
  if (/(.)\1{4,}/.test(value)) return "repeated characters";
  return null;
}

/**
 * Words, not a key: "Token", "authorization", "bogus-token", "expired_token",
 * "old-access-token-1111". Joined words may end in a short number. A single run
 * of letters counts only when it is short or reads like a word (lower case,
 * with at most a leading capital); random keys mix cases or carry digits.
 */
function looksLikeWords(value: string): boolean {
  const v = value.replace(/[.~+/=]+$/, "");
  if (/^[A-Za-z]+(?:[_\-.][A-Za-z]+)+(?:[_\-.]?\d{1,6})?$/.test(v)) return true;
  return /^[A-Za-z]+$/.test(v) && (v.length <= 12 || (v.length <= 24 && /^[A-Z]?[a-z]+$/.test(v)));
}

/**
 * A 40-character run of a path such as src/components/auth/AccountSwitcherModal
 * that the AWS secret pattern picked up: a file extension follows it, or every
 * part between its slashes is a plain word.
 */
function looksLikePath(value: string, after: string): boolean {
  if (/^\.[a-z][a-z0-9]{0,5}\b/.test(after)) return true;
  const parts = value.split("/").filter(Boolean);
  return parts.length >= 3 && parts.every((p) => /^[A-Za-z]+$/.test(p));
}

/** The match sits between the slashes of a regex literal, e.g. regex: /-----BEGIN .../g */
function insideRegexLiteral(line: string, start: number, length: number): boolean {
  const before = line.slice(0, start);
  const after = line.slice(start + length);
  const open = /(?:^|[=(:,[!&|?;{}]|return|\s)\s*\/(?![/*])(?:[^/\\\n]|\\.)*$/.test(before);
  const close = /^(?:[^/\\\n]|\\.)*\/[dgimsuyv]*\s*(?:[,;)\].}]|$|\.(?:test|exec)\b)/.test(after);
  return open && close;
}

/**
 * A Google key in a Firebase web config: assigned to apiKey next to authDomain or
 * firebase settings, or to a variable that names Firebase. Firebase publishes these
 * keys in every web app on purpose, so they are not a leak. A key named for Gemini or
 * another Google AI service is never one of these.
 */
function isFirebaseWebKey(lineText: string, startIndex: number, nearby: string): boolean {
  const name = variableBefore(lineText, startIndex) ?? "";
  if (/gemini|genai|generative|google_?ai|aistudio|vertex/i.test(name)) return false;
  if (/firebase/i.test(name)) return true;
  return /^apiKey$/i.test(name) && /authDomain|firebaseapp\.com|firebaseConfig|messagingSenderId|initializeApp/i.test(nearby);
}

/**
 * A short word followed by counting digits (key_1234, pass_7890, token-345): how docs write a
 * stand-in password. Counting wraps after 9, so 7890 counts too.
 */
function isWordAndCount(value: string): boolean {
  const m = /^[A-Za-z]{2,10}[_-]?(\d{3,6})$/.exec(value);
  if (!m) return false;
  const digits = m[1];
  for (let i = 1; i < digits.length; i++) {
    if (Number(digits[i]) !== (Number(digits[i - 1]) + 1) % 10) return false;
  }
  return true;
}

function isCommentLine(line: string): boolean {
  return /^\s*(?:\/\/|#|\*|\/\*|<!--|--)/.test(line);
}
