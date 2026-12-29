/**
 * Report model: turns a scan report into the sections the results view shows.
 *
 *   1. Verdict      - badge, one line on what it means and what to do. From the existing verdict.
 *   2. Issues       - one numbered card per security finding: plain title, type tag with its CWE,
 *                     priority, the scanner's own 1-2 sentence explanation, file and line, and the
 *                     faulty code as the scanner took it from the file.
 *   3. What this means for you - written by the AI from all the issues (report.impactSummary), with
 *                     each issue cited by number. Without it, each issue's own impact as the scanner
 *                     wrote it. Never stock text: with neither, the section is left out.
 *   4. Fix prompt   - ONE prompt for an AI coding tool, at most MAX_PROMPT_LINES lines, most urgent
 *                     first; what doesn't fit waits for the next scan.
 *   5. Things only you can do - steps a coding tool can't take (replace a leaked key...).
 *
 * Every sentence about the code comes from the scanner's analysis of it (no source, no sentence).
 * Reports never name Cody's checks or say how many there are: that would show what the scan
 * does not look for.
 *
 * Pure functions with no AI call and no network: the same report always gives the same text.
 */
import { PROJECT_BATCH_FILES, readProjectProgress, type ProjectScanProgress } from './projectScan';
import {
  type ImpactKey,
  BROAD_CWES,
  getCategoryFromRule,
  getCleanIssueName,
  getImpactKey,
  getFailedChecks,
  describeFailedChecks,
  getFindingCode,
  QUOTE_NOT_FOUND_NOTE,
  type FailedCheck,
} from './findingsGrouping';
import { fenceLanguageForFile } from './pastedCodeLanguage';

// ─── Plain-English text per kind of problem ─────────────────────────────────

interface PlainIssue {
  /** Issue title: what goes wrong, at most about 8 words. */
  title: string;
  /** Short name of the type of problem, shown as a small tag with the CWE. */
  tag: string;
  /** Fix heading in the prompt. */
  fixTitle: string;
  /** How to tell the fix worked. */
  doneWhen: string;
  /** The usual change, used only when the scanner gave no fix of its own. */
  change: string;
}

export const PLAIN_ISSUES: Record<ImpactKey, PlainIssue> = {
  plaintext: {
    title: 'Passwords are stored in readable form',
    tag: 'Plain-text passwords',
    fixTitle: 'Store passwords hashed, never readable',
    doneWhen: 'new passwords are saved as bcrypt or argon2 hashes, and login still works.',
    change: 'Hash passwords with bcrypt or argon2 before saving them, and compare with the library\'s verify function at login.',
  },
  predictable: {
    title: 'Secret tokens can be guessed',
    tag: 'Guessable tokens',
    fixTitle: 'Make tokens with a secure random source',
    doneWhen: 'tokens come from crypto.randomBytes or crypto.randomUUID (or your platform\'s secure equivalent).',
    change: 'Generate the token with a cryptographically secure random function instead of Math.random, dates or hashes of user data.',
  },
  noExpiry: {
    title: 'Login tokens never expire',
    tag: 'Tokens never expire',
    fixTitle: 'Make login tokens expire',
    doneWhen: 'tokens carry an expiry time and expired tokens are rejected.',
    change: 'Give every login token a short expiry time and reject expired tokens.',
  },
  accessControl: {
    title: "Users can reach other users' data",
    tag: 'Missing access check (IDOR)',
    fixTitle: 'Check that the record belongs to the signed-in user',
    doneWhen: "requesting another user's record returns 403 or 404.",
    change: "Get the signed-in user from the session (return 401 if there is none) and only return or change records that belong to that user.",
  },
  cors: {
    title: 'Any website can call your API',
    tag: 'Open CORS',
    fixTitle: 'Only allow your own site to call your API',
    doneWhen: 'requests from websites not on your list get no CORS headers.',
    change: 'Replace the wildcard CORS origin with an explicit list of your own site addresses.',
  },
  infoLeak: {
    title: 'Errors reveal how your app works inside',
    tag: 'Information leak',
    fixTitle: 'Hide internal details in error responses',
    doneWhen: 'users see a short generic error; full details only go to server logs.',
    change: 'Return a short generic error message to the user and send the full error (stack trace, query, paths) only to server logs.',
  },
  enumeration: {
    title: 'Anyone can check who has an account',
    tag: 'Account enumeration',
    fixTitle: 'Answer the same way whether or not an account exists',
    doneWhen: 'login and password-reset responses look the same for known and unknown emails.',
    change: 'Use the same message and status code for "wrong password" and "no such account", and for password resets.',
  },
  cleartext: {
    title: 'Data travels without encryption',
    tag: 'Unencrypted connection',
    fixTitle: 'Send data over HTTPS only',
    doneWhen: 'no http:// addresses remain for API calls or logins.',
    change: 'Use https:// for every request that carries logins or user data.',
  },
  clientStorage: {
    title: 'Login tokens are stored where scripts can read them',
    tag: 'Token in browser storage',
    fixTitle: 'Keep login tokens out of browser storage',
    doneWhen: 'the token lives in an httpOnly, secure cookie, not in localStorage or sessionStorage.',
    change: 'Store the login token in an httpOnly, secure, SameSite cookie set by the server instead of localStorage.',
  },
  jwt: {
    title: 'Login tokens can be faked',
    tag: 'Unverified login token (JWT)',
    fixTitle: "Verify every login token's signature",
    doneWhen: "a token with an edited payload, or with the 'none' algorithm, is rejected.",
    change: "Verify the token's signature with your secret and a fixed algorithm (jwt.verify, not jwt.decode) before trusting anything in it.",
  },
  privilege: {
    title: 'Users can give themselves more rights',
    tag: 'Privilege escalation',
    fixTitle: 'Decide roles and permissions on the server',
    doneWhen: "a user can't raise their own role or reach admin-only actions.",
    change: "Take each user's role from your own records on the server, never from anything the user sends, and check it before every protected action.",
  },
  weakHash: {
    title: 'Passwords use weak scrambling',
    tag: 'Weak password hashing',
    fixTitle: 'Hash passwords with bcrypt or argon2',
    doneWhen: 'new passwords use bcrypt or argon2 and existing users can still log in.',
    change: 'Replace MD5/SHA-1 password hashing with bcrypt or argon2; re-hash each user\'s password on their next successful login.',
  },
  sql: {
    title: 'Database queries can be hijacked',
    tag: 'SQL injection',
    fixTitle: 'Use parameterized database queries',
    doneWhen: 'user input is passed as query parameters, never pasted into the SQL text.',
    change: 'Pass user input as query parameters (placeholders) instead of building the SQL string from it.',
  },
  xss: {
    title: 'User content can run code in browsers',
    tag: 'Cross-site scripting (XSS)',
    fixTitle: 'Show user content as text, not HTML',
    doneWhen: 'content containing <script>alert(1)</script> appears as plain text.',
    change: 'Render user content as plain text. If HTML formatting is really needed, clean it with DOMPurify first.',
  },
  traversal: {
    title: 'File paths can escape their folder',
    tag: 'Path traversal',
    fixTitle: 'Keep file access inside its folder',
    doneWhen: 'a path containing ../ is rejected.',
    change: 'Resolve the requested path against the allowed folder and reject it if the result is outside that folder.',
  },
  ssrf: {
    title: 'Your server can be told to fetch any URL',
    tag: 'Server-side request forgery (SSRF)',
    fixTitle: 'Only fetch URLs from an allowed list',
    doneWhen: 'requests to internal or unlisted addresses are refused.',
    change: 'Only fetch URLs whose host is on an explicit allow list, and block private and internal addresses.',
  },
  command: {
    title: 'Input can run commands on your server',
    tag: 'Command injection',
    fixTitle: 'Never run user input as code or commands',
    doneWhen: 'user input never reaches eval, exec, a shell or new Function.',
    change: 'Remove eval/exec on user input. Call the needed function directly, or pass arguments as an array without a shell.',
  },
  secret: {
    title: 'A secret key is in your code',
    tag: 'Hard-coded secret',
    fixTitle: 'Move the secret key out of the code',
    doneWhen: 'the key is read from an environment variable and no longer appears in any file.',
    change: 'Read the key from an environment variable on the server instead. Browser code must never hold a secret key.',
  },
  dataExposure: {
    title: 'Private data is sent to the wrong people',
    tag: 'Sensitive data exposure',
    fixTitle: 'Send only the data each user should see',
    doneWhen: 'responses contain only the fields the person asking is allowed to see.',
    change: 'Return only the fields the caller needs, and leave out passwords, tokens and other users\' private details.',
  },
  nonceReuse: {
    title: 'Encrypted data reuses the same nonce',
    tag: 'Nonce reuse',
    fixTitle: 'Use a fresh random nonce for every encryption',
    doneWhen: 'each encryption uses a new random nonce, so no two encrypted values share one.',
    change: 'Generate a new random nonce (IV) for every encryption with a secure random source. Decryption needs that nonce: if it is not already saved with the encrypted value, save it there.',
  },
  dos: {
    title: 'Some inputs can freeze your app',
    tag: 'Denial of service',
    fixTitle: 'Limit the size and cost of user input',
    doneWhen: 'oversized or tricky input is rejected quickly.',
    change: 'Limit input size and avoid regular expressions or loops whose cost grows with attacker-controlled input.',
  },
};

/**
 * Plain names for the scanner's categories, for findings with no plain text of their own.
 * The scanner's internal category codes (SECRET_EXPOSURE...) are never shown to users.
 */
const CATEGORY_PLAIN: Record<string, { title: string; tag: string }> = {
  SECRET_EXPOSURE: { title: 'Sensitive data can leak', tag: 'Sensitive data exposure' },
  INPUT_VALIDATION: { title: "Input isn't checked before it's used", tag: 'Unchecked input' },
  BUSINESS_LOGIC_FLAW: { title: "Your app's rules can be bent", tag: 'Logic flaw' },
  AUTH_BYPASS: { title: 'Login checks can be skipped', tag: 'Login bypass' },
  AUTHORIZATION_FAILURE: { title: "Users can do things they shouldn't", tag: 'Missing permission check' },
  INSECURE_CONFIGURATION: { title: 'A risky setting is turned on', tag: 'Insecure setting' },
  CRYPTOGRAPHIC_FAILURE: { title: 'Encryption is used unsafely', tag: 'Weak cryptography' },
  JWT_SECURITY: { title: 'Login tokens are handled unsafely', tag: 'Login token handling' },
  DEPENDENCY_RISK: { title: 'A package you use is risky', tag: 'Risky package' },
  SQL_INJECTION: { title: 'Database queries can be hijacked', tag: 'SQL injection' },
  XSS: { title: 'User content can run code in browsers', tag: 'Cross-site scripting (XSS)' },
  PATH_TRAVERSAL: { title: 'File paths can escape their folder', tag: 'Path traversal' },
  SSRF: { title: 'Your server can be told to fetch any URL', tag: 'Server-side request forgery (SSRF)' },
};
const GENERIC_PLAIN = { title: 'Possible security problem', tag: 'Security issue' };

/**
 * Title and tag for a finding with no plain text of its own: the scanner's own words when it
 * wrote a name, a plain name for its category otherwise. Never an internal code.
 */
function fallbackPlain(finding: any, technicalName: string): { title: string; tag: string } {
  const isCode = /^[A-Z0-9_ ]+$/.test(technicalName) && /[A-Z]/.test(technicalName);
  const category = String(finding?.vulnerabilityClass || (isCode ? technicalName : '')).toUpperCase().replace(/ /g, '_');
  const plain = CATEGORY_PLAIN[category] ?? GENERIC_PLAIN;
  // The scanner's own readable name, with its category's plain name as the small tag.
  if (technicalName && !isCode && technicalName !== 'Finding') return { title: technicalName, tag: plain.tag };
  return plain;
}

/** Plain kind of a problem, for a line about it ("Possible SQL injection at..."); null when unknown. */
function plainKindTag(finding: any): string | null {
  const key = getImpactKey(finding);
  if (key) return PLAIN_ISSUES[key].tag;
  return CATEGORY_PLAIN[String(finding?.vulnerabilityClass || '')]?.tag ?? null;
}

// ─── Types ───────────────────────────────────────────────────────────────────

export type Tier = 'now' | 'soon' | 'look';
export type ScanKind = 'pr' | 'project' | 'upload' | 'paste';
/** 'nothing': the scan held no code to check (docs only, comments only, .env without secrets). */
export type ReportStatus = 'fail' | 'pass' | 'unverified' | 'nothing';

/** What the scan could not cover, in plain words: a few short bullets and one next step. */
export interface LimitsView {
  items: string[];
  next: string | null;
}

export const TIER_LABEL: Record<Tier, string> = { now: 'Fix now', soon: 'Fix soon', look: 'Worth a look' };

export interface ReportIssue {
  /** Number shown on the card and cited in "What this means for you", starting at 1. */
  n: number;
  tier: Tier;
  key?: ImpactKey;
  /** What went wrong, in plain words. */
  title: string;
  /** The type of problem and its precise CWE, e.g. "SQL injection · CWE-89". */
  tag: string;
  /** One or two sentences from the scanner on what is wrong in this code. */
  why: string;
  file: string | null;
  line: number | null;
  /** The faulty code with anything that looks like a live secret masked: real numbered file lines ("12| code") when the scanner gave them. */
  snippet: string | null;
  /** Other places with the same problem, as "file:line". */
  alsoAt: string[];
  /** The scanner quoted code that is not in the file: the finding needs a look by hand. */
  quoteNotFound: boolean;
  /** The scanner's own name for the issue. */
  technicalName: string;
  /** For a secret the secret detector found: which one and whose. */
  secret: FoundSecret | null;
  finding: any;
}

/** A secret the scanner's secret detector found: never the value, at most its last 4 characters. */
export interface FoundSecret {
  /** Plain name that sits inside a sentence: "OpenAI API key", "password". */
  name: string;
  /** Whose: the service or host that issued it ("OpenAI", "Neon"). */
  owner: string | null;
  /** The variable or setting it is assigned to ("apiKey"). */
  variable: string | null;
  /** Last 4 characters of a long key, to find it in a dashboard. */
  ending: string | null;
  /** "project abcdefghij", "host db.example.com". */
  detail: string | null;
  rotate: 'service' | 'database' | 'own' | 'password' | 'privateKey' | 'unknown';
}

/** A piece of a "What this means for you" paragraph: words, or the number of the issue they are about. */
export type ImpactPart = { text: string } | { ref: number };

export interface ImpactParagraph {
  lead: string | null;
  parts: ImpactPart[];
}

export interface ImpactView {
  /** 'ai': written by the AI from all the issues; 'issues': each issue's own impact as the scanner wrote it. */
  source: 'ai' | 'issues';
  paragraphs: ImpactParagraph[];
  bottomLine: string | null;
  /** Issues left out of the paragraphs (only when they come from the issues one by one). */
  more: number;
}

export interface HumanTask {
  title: string;
  why: string;
  steps: string[];
}

export interface FixPlan {
  /** One prompt to paste into an AI coding tool, at most MAX_PROMPT_LINES lines. */
  prompt: string;
  lineCount: number;
  /** Issues the prompt covers; the rest wait for the next scan. */
  covered: number;
  total: number;
  humanTasks: HumanTask[];
}

export interface ReportContext {
  kind: ScanKind;
  /** e.g. 'PR #42 "Add checkout"' or 'Whole project · main'. */
  scopeLabel?: string | null;
  /** Link to a file and line at the scanned commit, when one can be built. */
  fileLink?: (file: string, line: number | null) => string | null;
}

export interface ReportModel {
  status: ReportStatus;
  verdict: 'PASS' | 'FAIL' | 'NOT_VERIFIED';
  kind: ScanKind;
  badge: string;
  /** One line under the verdict: what it means and what to do next. */
  headline: string;
  scopeLabel: string | null;
  issues: ReportIssue[];
  /** Code quality, style and performance notes: never in the verdict or the fix prompt; download only. */
  otherNotes: any[];
  impact: ImpactView | null;
  fix: FixPlan | null;
  /** A step only the user can take, which can't wait: shown next to the verdict. */
  urgent: string | null;
  /** Checks that didn't finish. Only used to say the scan is incomplete; never shown by name. */
  failedChecks: FailedCheck[];
  /** A line on what this scan could not see (pasted code). */
  caveat: string | null;
  /** What the scan could not cover and what to do about it; null when it covered everything. */
  limits: LimitsView | null;
  /** Languages of the code the scan read, most code first (e.g. ["TypeScript"]); empty when unknown. */
  languages: string[];
  /**
   * Whole-project scans: how far the scan has got, over all its parts. "Scan Pending"
   * checks the next files when pendingFiles > 0. Null for other scans and older reports.
   */
  projectProgress: ProjectScanProgress | null;
  fileLink?: ReportContext['fileLink'];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** The fix prompt's length limit: longer prompts get fixes dropped or botched by coding tools. */
export const MAX_PROMPT_LINES = 40;
/**
 * "Fix now" problems never wait for the next scan: they may take the prompt up to this many lines.
 * Past it (a very long list), the rest of them wait too, and the prompt says so.
 */
export const MAX_PROMPT_LINES_URGENT = 60;
/** A suggested change longer than this many lines is cut in the prompt. */
const MAX_CHANGE_LINES = 6;
/** Without the AI's summary, at most this many issues' own impacts are shown. */
const MAX_IMPACT_FALLBACK = 4;

export function getTier(finding: any): Tier {
  const sev = String(finding?._severityLabel || finding?.severity || '').toLowerCase();
  if (sev === 'critical' || sev === 'high') return 'now';
  if (sev === 'warning' || sev === 'medium') return 'soon';
  return 'look';
}

const TIER_RANK: Record<Tier, number> = { now: 0, soon: 1, look: 2 };

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}/g,
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bgl(?:pat|dt|rt|ptt|oas|cbt|ft|imt|agent|soat|ffct)-[A-Za-z0-9_.-]{16,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bpypi-Ag[A-Za-z0-9_-]{30,}/g,
  /\bdo[por]_v1_[a-f0-9]{32,}/g,
  /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{24,}/g,
  /\bxox[a-z](?:\.xox[a-z])?-[A-Za-z0-9-]{10,}/g,
  /\bxapp-\d-[A-Za-z0-9-]{20,}/g,
  /(?<![A-Za-z0-9_~.-])[A-Za-z0-9_~.-]{3}\dQ~[A-Za-z0-9_~.-]{31,34}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
  /\bre_[A-Za-z0-9]{6,12}_[A-Za-z0-9]{16,}/g,
  /\bkey-[0-9a-f]{32}\b/g,
  /\b\d{6,12}:A[A-Za-z0-9_-]{34}(?![A-Za-z0-9_-])/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\b(?:gsk|hf|r8)_[A-Za-z0-9]{20,}/g,
  /\b(?:sbp_(?:v0_)?|sb_secret_)[A-Za-z0-9_-]{16,}/g,
  /\bwhsec_[A-Za-z0-9+/=]{16,}/g,
];

/**
 * Masks anything that looks like a live key. The scanner already redacts secrets; this is a second
 * guard, because the fix prompt is pasted into third-party AI tools.
 */
export function maskSecrets(text: string): string {
  let out = text;
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '-----BEGIN PRIVATE KEY----- •••••••• (hidden)');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m) => `${m.slice(0, Math.min(8, Math.floor(m.length / 3)))}••••••••`);
  }
  // The secret part of a webhook address, keeping the service's own part readable.
  out = out.replace(/(hooks\.slack\.com\/(?:services|workflows|triggers)\/)(?!<REDACTED)[A-Za-z0-9/]{16,}/g, '$1••••••••');
  out = out.replace(/(discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/)(?!<REDACTED)[A-Za-z0-9_/-]{40,}/g, '$1••••••••');
  // Azure keys inside connection strings and links, keeping the names around them readable.
  out = out.replace(/((?:AccountKey|SharedAccessKey)=)(?!<REDACTED)[A-Za-z0-9+/]{30,}={0,2}/g, '$1••••••••');
  out = out.replace(/([?&;]sig=)(?!<REDACTED)[A-Za-z0-9%+/=]{30,}/g, '$1••••••••');
  // A password inside a connection string: postgres://user:password@host.
  out = out.replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@"'`<]*:)(?!<REDACTED)([^@\s"'`<]{3,})(@)/gi, '$1••••••••$3');
  return out;
}

/**
 * Up to `count` whole sentences of a text, as many as fit in about `max` characters. Never cut
 * mid-sentence: the first sentence is kept whole up to twice `max`, and only a sentence longer
 * than that is cut at a word.
 */
function sentences(text: string, count = 1, max = 220): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  // A sentence ends at . ! or ? followed by a space and a capital, digit or quote, so code like
  // jwt.decode() or req.principal, and "e.g. this", stay inside their sentence.
  const found = clean.replace(/([.!?])\s+(?=[A-Z0-9"'`(\[])/g, '$1\n').split('\n').map(s => s.trim()).filter(Boolean);
  let picked = found[0];
  for (const next of found.slice(1, count)) {
    if (picked.length + 1 + next.length > max) break;
    picked = `${picked} ${next}`;
  }
  if (picked.length <= max * 2) return picked;
  const cut = picked.slice(0, max * 2);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max * 2).replace(/[,;:\s]+$/, '')}…`;
}

function getSnippet(finding: any): string | null {
  const raw = getFindingCode(finding);
  if (!raw || typeof raw !== 'string' || !raw.trim()) return null;
  const lines = raw.replace(/\t/g, '  ').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  // Real numbered file lines keep their indentation; a bare quote loses the indent its lines share.
  if (lines.every(l => NUMBERED_LINE.test(l))) return maskSecrets(lines.join('\n'));
  const indent = Math.min(...lines.filter(l => l.trim()).map(l => l.match(/^ */)![0].length));
  return maskSecrets(lines.map(l => l.slice(indent)).join('\n'));
}

function isSecurity(finding: any): boolean {
  return (finding?.category || getCategoryFromRule(finding?.rule)) === 'security';
}

/** The finding's most precise CWE, as "CWE-89"; broad parents only when nothing better is given. */
function preciseCwe(finding: any): string | null {
  const ids = (Array.isArray(finding?.cwes) ? finding.cwes : [])
    .map((raw: unknown) => String(raw).toUpperCase().match(/CWE-?(\d+)/)?.[1])
    .filter((id: string | undefined): id is string => !!id);
  const id = ids.find((x: string) => !BROAD_CWES.has(x)) ?? ids[0];
  return id ? `CWE-${id}` : null;
}

/** Kind of scan, from the report and the workflow or stored review type. */
export function getScanKind(report: any, workflowOrReviewType?: string | null): ScanKind {
  const t = String(workflowOrReviewType || report?.reviewType || '').toLowerCase();
  if (t === 'paste' || report?.reviewType === 'paste') return 'paste';
  if (t === 'upload' || report?.reviewType === 'upload') return 'upload';
  if (report?.scope === 'project' || report?.pullRequest?.scope === 'project') return 'project';
  if (['github', 'gitlab', 'bitbucket'].includes(t)) return 'pr';
  if (report?.repository?.name === 'paste_snippet') return 'paste';
  if (report?.pullRequest || report?.repository?.prNumber) return 'pr';
  return 'upload';
}

/** Link to a file at the scanned commit on GitHub; null when the report lacks what it needs. */
export function makeGithubFileLink(owner?: string | null, name?: string | null, commitSha?: string | null) {
  if (!owner || !name || !commitSha) return undefined;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name) || !/^[0-9a-f]{7,40}$/i.test(commitSha)) return undefined;
  return (file: string, line: number | null) => {
    if (!file || file.includes('..')) return null;
    const path = file.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    return `https://github.com/${owner}/${name}/blob/${commitSha}/${path}${line ? `#L${line}` : ''}`;
  };
}

/** "BUSINESS_LOGIC_FLAW" -> "Business logic flaw": a scanner label made readable when we have no plain name. */
export function readableName(name: string): string {
  if (!/^[A-Z0-9_ ]+$/.test(name) || !/[A-Z]/.test(name)) return name;
  const words = name.toLowerCase().split(/[_ ]+/).filter(Boolean)
    .map(w => ({ xss: 'XSS', sql: 'SQL', jwt: 'JWT', cors: 'CORS', ssrf: 'SSRF', idor: 'IDOR', csrf: 'CSRF', api: 'API' } as Record<string, string>)[w] ?? w);
  const text = words.join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ─── Issues ──────────────────────────────────────────────────────────────────

const ROTATE_KINDS = new Set(['service', 'database', 'own', 'password', 'privateKey', 'unknown']);

/** The scanner's description of a found secret (report.findings[].secret); null for anything else. */
export function readFoundSecret(finding: any): FoundSecret | null {
  const s = finding?.secret;
  if (!s || typeof s !== 'object' || typeof s.name !== 'string' || !s.name.trim()) return null;
  const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  return {
    name: s.name.trim().slice(0, 80),
    owner: text(s.owner, 40),
    variable: text(s.variable, 64),
    ending: typeof s.ending === 'string' && /^[A-Za-z0-9+/=_-]{1,4}$/.test(s.ending) ? s.ending : null,
    detail: text(s.detail, 80),
    rotate: ROTATE_KINDS.has(s.rotate) ? s.rotate : 'unknown',
  };
}

/** "OpenAI API key", "npm token": a capital, except for names that are written lower case. */
function capName(name: string): string {
  return /^npm\b/.test(name) ? name : name.charAt(0).toUpperCase() + name.slice(1);
}

const SETTINGS_FILE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.envrc|[^/]+\.env|\.npmrc|\.pypirc|\.netrc)$/i;

/** Card title for a found secret: "OpenAI API key found in your code", "Stripe live secret key found in .env". */
function secretTitle(secret: FoundSecret, file: string | null): string {
  const settings = file && SETTINGS_FILE.test(file) ? file.split('/').pop() : null;
  return `${capName(secret.name)} found in ${settings ?? 'your code'}`;
}

/** How to make one leaked secret useless, as one "Do this yourself" step. */
function secretStep(secret: FoundSecret, file: string | null): string {
  const which = [secret.detail, secret.ending ? `ends in …${secret.ending}` : null, !secret.ending && file ? file : null]
    .filter(Boolean).join(', ');
  const label = `${capName(secret.name)}${which ? ` (${which})` : ''}`;
  const signIn = /jwt|session|nextauth|auth\.js/i.test(secret.name) ? ' (everyone will need to sign in again)' : '';
  if (/^discord bot token/i.test(secret.name)) {
    return `${label}: in the Discord Developer Portal, reset the bot's token; the old one stops working`;
  }
  if (/^twilio auth token/i.test(secret.name)) {
    return `${label}: in the Twilio Console, create a secondary auth token and promote it; the old one stops working`;
  }
  if (/^azure storage account key/i.test(secret.name)) {
    return `${label}: in the Azure portal, open the storage account's Access keys and rotate this key; the old one stops working`;
  }
  if (/^azure sas token/i.test(secret.name)) {
    return `${label}: to stop the old link, rotate the storage account key it was signed with, then make a new link that expires soon`;
  }
  if (/^azure (?:service bus|event hubs|iot hub|shared access) key/i.test(secret.name)) {
    return `${label}: in the Azure portal, regenerate this shared access policy's key; the old one stops working`;
  }
  if (/^azure app client secret/i.test(secret.name)) {
    return `${label}: in the Azure portal (App registrations, Certificates & secrets), add a new client secret, then delete this one`;
  }
  if (/^telegram bot token/i.test(secret.name)) {
    return `${label}: send /revoke to @BotFather in Telegram to get a new token; the old one stops working`;
  }
  if (/webhook url/i.test(secret.name)) {
    return `${label}: ${secret.owner ? `in ${secret.owner}, ` : ''}make a new webhook, then delete the old one so it stops working`;
  }
  if (/service_role/.test(secret.name)) {
    return `${label}: in your Supabase project's API settings, create a new secret key and turn off the old service_role key`;
  }
  switch (secret.rotate) {
    case 'service':
      return secret.owner
        ? `${label}: make a new one in your ${secret.owner} account, then delete the old one so it stops working`
        : `${label}: make a new one where it came from, then delete the old one`;
    case 'database':
      return `${label}: change the password ${secret.owner ? `in ${secret.owner}` : 'in your database settings'}, then update your connection string`;
    case 'own':
      return `${label}: replace it with a new long random value${signIn}`;
    case 'password':
      return `${label}: change this password everywhere it is used`;
    case 'privateKey':
      return `${label}: make a new key pair, and remove the old public key wherever it is trusted`;
    default:
      return `${label}: make a new one where it came from, then delete the old one`;
  }
}

/**
 * The leaked secrets in a phrase after "the" or "your": "leaked OpenAI API key",
 * "leaked OpenAI API key and Stripe live secret key", "3 leaked secrets (OpenAI API key, … and 1 more)".
 */
function leakedList(secrets: FoundSecret[]): string {
  const names = Array.from(new Set(secrets.map(s => s.name)));
  if (names.length === 1) return `leaked ${names[0]}`;
  if (names.length === 2) return `leaked ${names[0]} and ${names[1]}`;
  const rest = names.length - 2;
  return `${names.length} leaked secrets (${names[0]}, ${names[1]} and ${rest} more)`;
}

export function buildIssues(findings: any[]): ReportIssue[] {
  const security = (Array.isArray(findings) ? findings : [])
    .filter((f) => f !== null && typeof f === 'object' && isSecurity(f));
  const sorted = security
    .map((finding, idx) => ({ finding, idx, tier: getTier(finding) }))
    .sort((a, b) => {
      if (TIER_RANK[a.tier] !== TIER_RANK[b.tier]) return TIER_RANK[a.tier] - TIER_RANK[b.tier];
      const fa = String(a.finding.primaryLocation?.file || a.finding.file || '');
      const fb = String(b.finding.primaryLocation?.file || b.finding.file || '');
      if (fa !== fb) return fa < fb ? -1 : 1;
      const la = Number(a.finding.primaryLocation?.line || a.finding.line || 0);
      const lb = Number(b.finding.primaryLocation?.line || b.finding.line || 0);
      return la - lb || a.idx - b.idx;
    });

  return sorted.map(({ finding, tier }, i) => {
    const key = getImpactKey(finding);
    const technicalName = getCleanIssueName(finding);
    const description = finding.description || finding.message || '';
    const rawFile = finding.primaryLocation?.file || finding.file;
    const file = typeof rawFile === 'string' && rawFile ? rawFile : null;
    const line = Number(finding.primaryLocation?.line || finding.line) || null;
    const cwe = preciseCwe(finding);
    const alsoAt = (Array.isArray(finding.occurrences) ? finding.occurrences : [])
      .filter((o: any) => o && (o.file || o.line) && !((o.file || file) === file && Number(o.line) === line))
      .map((o: any) => `${o.file || file || 'line'}${o.line ? `:${o.line}` : ''}`);
    const plain = key ? PLAIN_ISSUES[key] : fallbackPlain(finding, technicalName);
    const secret = readFoundSecret(finding);
    return {
      n: i + 1,
      tier,
      key,
      title: secret ? secretTitle(secret, file) : plain.title,
      tag: `${plain.tag}${cwe ? ` · ${cwe}` : ''}`,
      why: maskSecrets(sentences(description, 2, 300)),
      file,
      line,
      snippet: getSnippet(finding),
      alsoAt,
      quoteNotFound: finding.quoteNotFound === true,
      technicalName,
      secret,
      finding,
    };
  });
}

// ─── What this means for you ────────────────────────────────────────────────

/** What could happen, as the scanner wrote it for this code; empty when it wrote nothing. */
function scannerImpact(issue: ReportIssue): string {
  const own = [issue.finding?.impact, issue.finding?.scenario].find(t => typeof t === 'string' && t.trim());
  return own ? maskSecrets(own.trim()) : '';
}

/**
 * The AI's summary from the report (report.impactSummary), with its [f1] citations turned into
 * issue numbers. Without one, each issue's own impact as the scanner wrote it. Never stock text:
 * with neither, the section is left out.
 */
export function buildImpact(report: any, issues: ReportIssue[]): ImpactView | null {
  if (!issues.length) return null;
  const summary = report?.impactSummary;
  if (summary && Array.isArray(summary.paragraphs) && summary.refs && typeof summary.refs === 'object') {
    const numberOf = (ref: string): number | null => {
      const id = summary.refs[ref];
      const issue = id ? issues.find(i => i.finding?.findingId === id) : undefined;
      return issue ? issue.n : null;
    };
    const paragraphs: ImpactParagraph[] = [];
    for (const p of summary.paragraphs) {
      const text = maskSecrets(String(p?.text || ''));
      const parts: ImpactPart[] = [];
      let last = 0;
      // Citations: [f1], or several in one bracket such as [f2, f3] or [f2 and f3].
      for (const m of text.matchAll(CITATION)) {
        if (m.index! > last) parts.push({ text: text.slice(last, m.index) });
        for (const id of m[1].match(/f\d+/gi) || []) {
          const n = numberOf(id.toLowerCase());
          const prev = parts[parts.length - 1];
          if (n && !(prev && 'ref' in prev && prev.ref === n)) parts.push({ ref: n });
        }
        last = m.index! + m[0].length;
      }
      if (last < text.length) parts.push({ text: text.slice(last) });
      if (parts.some(x => 'text' in x && x.text.trim())) {
        paragraphs.push({ lead: typeof p?.lead === 'string' && p.lead.trim() ? maskSecrets(p.lead.trim()) : null, parts });
      }
    }
    if (paragraphs.length) {
      const bottom = typeof summary.bottomLine === 'string' ? maskSecrets(summary.bottomLine.trim()) : '';
      return { source: 'ai', paragraphs, bottomLine: bottom || null, more: 0 };
    }
  }

  const own = issues.filter(i => scannerImpact(i));
  if (!own.length) return null;
  const shown = own.slice(0, MAX_IMPACT_FALLBACK);
  return {
    source: 'issues',
    paragraphs: shown.map(i => ({ lead: i.title, parts: [{ text: sentences(scannerImpact(i), 2, 320) }, { ref: i.n }] })),
    bottomLine: null,
    more: issues.length - shown.length,
  };
}

/** One or more citation ids in square brackets: [f1], [f2, f3], [f2 and f3]. */
const CITATION = /\s*\[\s*(f\d+(?:\s*(?:,|;|&|and)\s*f\d+)*)\s*\]/gi;

/** A paragraph as plain text, citing issues as [1]. */
export function impactText(p: ImpactParagraph): string {
  const body = p.parts.map(x => ('ref' in x ? ` [${x.ref}]` : x.text)).join('').replace(/\s+/g, ' ').trim();
  return p.lead ? `${p.lead}. ${body}` : body;
}

// ─── Fix prompt ──────────────────────────────────────────────────────────────

interface FixItem {
  title: string;
  issues: ReportIssue[];
  change: string;
  doneWhen: string;
}

const NUMBERED_LINE = /^(\d+)\| ?/;

/** The scanner's suggested change, cut to a few lines; the stock change only when it gave none. */
function changeText(text: string): string {
  const lines = String(text || '').trim().split('\n');
  const kept = lines.slice(0, MAX_CHANGE_LINES).join('\n');
  const cut = kept.length > 700 ? `${kept.slice(0, 700).replace(/\s+\S*$/, '')}…` : kept;
  return lines.length > MAX_CHANGE_LINES && !cut.endsWith('…') ? `${cut}\n…` : cut;
}

function buildFixItems(issues: ReportIssue[]): FixItem[] {
  const groups: FixItem[] = [];
  const byId = new Map<string, FixItem>();
  for (const issue of issues) {
    const id = issue.key ? `k:${issue.key}` : `t:${issue.title.toLowerCase()}`;
    let item = byId.get(id);
    if (!item) {
      const plain = issue.key ? PLAIN_ISSUES[issue.key] : undefined;
      item = {
        title: plain ? plain.fixTitle : `Fix: ${issue.title}`,
        issues: [],
        change: '',
        doneWhen: plain ? plain.doneWhen : 'the problem described above is gone and the app still builds.',
      };
      byId.set(id, item);
      groups.push(item);
    }
    item.issues.push(issue);
  }
  for (const item of groups) {
    const plain = item.issues[0].key ? PLAIN_ISSUES[item.issues[0].key] : undefined;
    const own = item.issues.map(i => i.finding.suggestion || i.finding.remediation).find(s => typeof s === 'string' && s.trim());
    const leakedIn = item.issues[0].key === 'secret' && item.issues.length > 1 ? secretPlaces(item.issues) : null;
    item.change = leakedIn
      // Several leaked secrets: one fix that fits each place, not the first secret's own.
      ? [leakedIn.code ? plain!.change : null, leakedIn.settings.length ? `Delete ${leakedIn.settings.join(', ')} from the repository and add ${leakedIn.settings.length === 1 ? 'it' : 'them'} to .gitignore.` : null]
        .filter(Boolean).join(' ')
      : maskSecrets(changeText(own || plain?.change || 'Fix the problem described above.'));
    if (item.issues.length > 1) item.change += ' Apply the same fix in each place listed.';
  }
  return groups;
}

/** The flagged line's code, without its line number. */
function flaggedLine(issue: ReportIssue): string | null {
  if (!issue.snippet) return null;
  const lines = issue.snippet.split('\n');
  const own = issue.line ? lines.find(l => Number(l.match(NUMBERED_LINE)?.[1]) === issue.line) : undefined;
  const pick = own ?? lines.find(l => l.replace(NUMBERED_LINE, '').trim());
  const code = pick ? pick.replace(NUMBERED_LINE, '').trim() : '';
  return code ? (code.length > 120 ? `${code.slice(0, 120)}…` : code) : null;
}

function locationLabel(issue: ReportIssue, kind: ScanKind): string {
  const file = issue.file || (kind === 'paste' ? 'pasted code' : 'the code');
  return issue.line ? `${file} (line ${issue.line})` : file;
}

function renderItem(item: FixItem, index: number, kind: ScanKind): string[] {
  const places = item.issues.map(i => locationLabel(i, kind));
  const where = places.length <= 3 ? places.join(', ') : `${places.slice(0, 3).join(', ')} and ${places.length - 3} more`;
  const out = [`${index}) ${item.title}: ${where}`];
  const now = flaggedLine(item.issues[0]);
  if (now) out.push(`   Now: ${now}`);
  if (item.issues.some(i => i.quoteNotFound)) out.push(`   Note: ${QUOTE_NOT_FOUND_NOTE}`);
  out.push(...`   Do: ${item.change}`.split('\n').map((l, i) => (i === 0 ? l : `       ${l}`)));
  out.push(`   Done when: ${item.doneWhen}`);
  return out;
}

/** Where leaked secrets sit: in code, and/or in committed settings files (by file name). */
function secretPlaces(issues: ReportIssue[]): { code: boolean; settings: string[] } {
  const settings = new Set<string>();
  let code = false;
  for (const issue of issues) {
    if (issue.file && SETTINGS_FILE.test(issue.file)) settings.add(issue.file);
    else code = true;
  }
  return { code, settings: Array.from(settings) };
}

/** Most leaked secrets named one by one in "Do this yourself". */
const MAX_SECRET_STEPS = 6;

function buildHumanTasks(issues: ReportIssue[]): HumanTask[] {
  const tasks: HumanTask[] = [];
  const leaked = issues.filter(i => i.key === 'secret');
  const named = leaked.filter(i => i.secret);
  if (named.length) {
    // The detector said exactly which secrets leaked: one step for each, named, then where the new ones go.
    const files = Array.from(new Set(leaked.map(i => i.file).filter(Boolean))) as string[];
    const where = files.length ? ` (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''})` : '';
    const steps = Array.from(new Set(named.map(i => secretStep(i.secret!, i.file))));
    const shown = steps.slice(0, MAX_SECRET_STEPS);
    if (steps.length > shown.length) shown.push(`${steps.length - shown.length} more: see the list of issues above`);
    if (leaked.length > named.length) shown.push("Any other leaked key: make a new one where it came from, then delete the old one");
    tasks.push({
      // Up to two secrets are named in the title with their files; more are named in the steps.
      title: new Set(named.map(i => i.secret!.name)).size > 2
        ? `Replace the ${new Set(named.map(i => i.secret!.name)).size} leaked secrets${where}`
        : `Replace the ${leakedList(named.map(i => i.secret!))}${where}`,
      why: "It was in your code, so assume someone already has it. Moving it out of the code doesn't undo the leak.",
      steps: [...shown, "Put the new values in your hosting provider's settings (not in the code), then redeploy"],
    });
  } else if (leaked.length) {
    const files = Array.from(new Set(leaked.map(i => i.file).filter(Boolean))) as string[];
    const where = files.length ? ` (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''})` : '';
    tasks.push({
      title: `Replace the leaked secret key${where}`,
      why: "It was in your code, so assume someone already has it. Moving it out of the code doesn't undo the leak.",
      steps: [
        "A service's key (Stripe, OpenAI…): make a new one in its dashboard",
        'Then delete the old key in that dashboard so it stops working',
        "A key your app made up itself: generate a new long random value",
        "Put the new key in your hosting provider's settings, then redeploy",
      ],
    });
  }
  if (issues.some(i => i.key === 'plaintext' || i.key === 'weakHash')) {
    tasks.push({
      title: 'Protect passwords that are already saved',
      why: 'Passwords saved before the fix stay exposed until they are changed.',
      steps: ['Ask your users to reset their passwords, or force a reset at their next login.'],
    });
  }
  return tasks;
}

/**
 * One prompt for all the issues, most urgent first, within MAX_PROMPT_LINES lines. Issues that
 * don't fit are left for the next scan, and the prompt says so.
 */
export function buildFixPlan(issues: ReportIssue[], kind: ScanKind): FixPlan | null {
  if (!issues.length) return null;
  const items = buildFixItems(issues);
  const rules = [
    'Rules',
    '- Fix in this order, and make sure the app still builds after each fix.',
    "- Don't add new packages unless a fix above names one.",
    "- If a fix needs a decision I haven't given you, stop and ask me.",
    '- When done, list each file you changed, with one line on what changed.',
  ];
  // Counted in steps, so the number at the top matches the numbered steps below it.
  const intro = (n: number) => {
    const head = [
      `Make ${n === 1 ? 'this security fix' : `these ${n} security fixes`} in this project, and ONLY these changes.`,
      "Don't refactor, rename or restyle anything else. Line numbers are from before your edits.",
    ];
    if (kind === 'pr') head.push('These issues are in the changes on my current branch.');
    if (kind === 'paste') head.push('The code comes from a snippet I had checked; find these lines in my project.');
    return head;
  };

  // Items come most urgent first (issues are sorted by priority, and each item sits at its first
  // issue). Every "Fix now" item goes in, up to MAX_PROMPT_LINES_URGENT lines; the others only
  // while the prompt stays within MAX_PROMPT_LINES.
  const rendered = items.map((item, i) => renderItem(item, i + 1, kind));
  const urgent = (item: FixItem) => item.issues.some(i => i.tier === 'now');
  let take = 0;
  let used = intro(items.length).length + 1 + rules.length;
  while (take < rendered.length) {
    const left = rendered.length - take - 1;
    const cost = rendered[take].length + 1 + (left > 0 ? 2 : 0);
    const limit = urgent(items[take]) ? MAX_PROMPT_LINES_URGENT : MAX_PROMPT_LINES;
    if (take > 0 && used + cost > limit) break;
    used += rendered[take].length + 1;
    take++;
  }
  const covered = items.slice(0, take).reduce((n, item) => n + item.issues.length, 0);
  const body = rendered.slice(0, take).map(lines => lines.join('\n')).join('\n\n');
  const leftOut = items.length - take;
  const later = leftOut > 0
    ? `\n\nNot in this prompt: ${leftOut} more ${leftOut === 1 ? 'fix' : 'fixes'}. After these, I'll scan again and send ${leftOut === 1 ? 'it' : 'them'}.`
    : '';
  const prompt = `${intro(take).join('\n')}\n\n${body}${later}\n\n${rules.join('\n')}`;
  return {
    prompt,
    lineCount: prompt.split('\n').length,
    covered,
    total: issues.length,
    humanTasks: buildHumanTasks(issues),
  };
}

/** Prompt for one issue only. */
export function buildSingleFixPrompt(issue: ReportIssue, kind: ScanKind): string {
  return buildFixPlan([issue], kind)!.prompt;
}

// ─── Verdict ─────────────────────────────────────────────────────────────────

/** The scan's own account of what it could not cover (report.limits), checked for shape. */
interface ScanLimits {
  unseen: string[];
  unconfirmed: boolean;
  /** Each possible problem that couldn't be confirmed: its kind and place (newer scans only). */
  unconfirmedItems: { cwes: string[]; vulnerabilityClass: string; file: string | null; line: number | null }[];
  unreadFiles: { count: number; types: string[]; examples: string[] } | null;
  notCheckedFiles: { count: number; checked: number } | null;
  nothingToCheck: 'no_code' | 'env_no_secrets' | null;
  /** Only the browser's quick check ran: the full scan couldn't be reached. */
  quickCheckOnly: boolean;
}

function readLimits(report: any): ScanLimits {
  const l = report?.limits && typeof report.limits === 'object' ? report.limits : {};
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);
  const count = (v: unknown) => (typeof v === 'number' && v > 0 ? Math.floor(v) : 0);
  const unread = l.unreadFiles && count(l.unreadFiles.count)
    ? { count: count(l.unreadFiles.count), types: strings(l.unreadFiles.types), examples: strings(l.unreadFiles.examples) }
    : null;
  const notChecked = l.notCheckedFiles && count(l.notCheckedFiles.count)
    ? { count: count(l.notCheckedFiles.count), checked: count(l.notCheckedFiles.checked) }
    : null;
  return {
    unseen: strings(l.unseen).slice(0, 3),
    unconfirmed: l.unconfirmed === true,
    unconfirmedItems: (Array.isArray(l.unconfirmedItems) ? l.unconfirmedItems : [])
      .filter((u: any) => u && typeof u === 'object')
      .slice(0, 3)
      .map((u: any) => ({
        cwes: strings(u.cwes),
        vulnerabilityClass: typeof u.vulnerabilityClass === 'string' ? u.vulnerabilityClass : '',
        file: typeof u.file === 'string' && u.file ? u.file : null,
        line: typeof u.line === 'number' && u.line > 0 ? Math.floor(u.line) : null,
      })),
    unreadFiles: unread,
    notCheckedFiles: notChecked,
    nothingToCheck: l.nothingToCheck === 'no_code' || l.nothingToCheck === 'env_no_secrets' ? l.nothingToCheck : null,
    quickCheckOnly: report?.quickCheckOnly === true,
  };
}

const files = (n: number) => (n === 1 ? '1 file' : `${n} files`);

/** One short bullet per thing the scan couldn't cover, then one next step. Never names a check. */
function buildLimitsView(limits: ScanLimits, kind: ScanKind, progress: ProjectScanProgress | null = null): LimitsView | null {
  const items: string[] = [];
  let next: string | null = null;
  const nextIfNone = (text: string) => { if (!next) next = text; };

  if (limits.quickCheckOnly) {
    items.push("Only a quick check ran in your browser: the full scan couldn't be reached.");
    nextIfNone('Scan again for the full check.');
  }
  if (limits.unconfirmed) {
    if (limits.unconfirmedItems.length) {
      // Say what and where, so there is something to look at. Never which check raised it.
      for (const u of limits.unconfirmedItems) {
        const kind = plainKindTag(u);
        const what = kind ? `Possible ${/^[A-Z]{2}/.test(kind) ? kind : kind.charAt(0).toLowerCase() + kind.slice(1)}` : 'A possible problem';
        const where = u.file ? ` in ${u.file}${u.line ? `, line ${u.line}` : ''}` : u.line ? ` on line ${u.line}` : '';
        items.push(`${what}${where}: we couldn't confirm it from this code.`);
      }
    } else {
      items.push("A possible problem was flagged, but we couldn't confirm it from this code.");
    }
  }
  if (limits.unseen.length) {
    items.push(`This depends on code that wasn't included: ${limits.unseen.join('; ')}.`);
    nextIfNone(kind === 'paste' ? 'Paste that code together with this code, then scan again.'
      : kind === 'upload' ? 'Add those files to your upload, then scan again.'
      : kind === 'pr' ? "That code is outside this PR. Scan the whole project to include it."
      : 'Check that part yourself: it isn\'t in the code this scan read.');
  }
  if (limits.unconfirmed) {
    nextIfNone(limits.unconfirmedItems.length
      ? `Look at ${limits.unconfirmedItems.length === 1 ? 'that line' : 'those lines'} yourself, or ask someone who knows the code to check.`
      : 'Scan again. If this stays, ask someone to look over the code.');
  }
  if (limits.unreadFiles) {
    const { count, types, examples } = limits.unreadFiles;
    const which = types.length ? ` (${types.join(', ')})` : '';
    const like = examples.length ? `, like ${examples[0]}` : '';
    items.push(`${files(count)} in a language we can't read yet${which}${like}.`);
    nextIfNone(`Have ${count === 1 ? 'that file' : 'those files'} checked separately: we can't call them safe.`);
  }
  if (limits.notCheckedFiles && kind === 'project' && progress) {
    // A whole project scanned in parts: how far it got, and what Scan Pending does next.
    const { pendingFiles } = progress;
    const tooBig = Math.max(0, limits.notCheckedFiles.count - pendingFiles);
    if (pendingFiles > 0) {
      // The headline (or, with problems found, the progress bar) already gives "42 of 166 checked".
      items.push(`${files(pendingFiles)} ${pendingFiles === 1 ? 'is' : 'are'} pending: each scan checks up to ${PROJECT_BATCH_FILES} files, most important first.`);
    }
    if (tooBig > 0) items.push(`${files(tooBig)} ${tooBig === 1 ? 'is' : 'are'} too big to check in one scan.`);
    nextIfNone(pendingFiles > 0
      ? 'Scan Pending checks the next files and adds them to this report. Each part uses 1 scan.'
      : `Split ${tooBig === 1 ? 'that file' : 'those files'} into smaller ones, then scan the whole project again.`);
  } else if (limits.notCheckedFiles) {
    const { count, checked } = limits.notCheckedFiles;
    items.push(kind === 'pr'
      ? `${files(count)} in this PR weren't checked: the PR is bigger than one scan can read.`
      : `${files(count)} weren't checked: one scan reads ${checked ? `${checked} files, ` : ''}riskiest first.`);
    nextIfNone(kind === 'pr' ? 'Split it into smaller PRs so every file gets checked.'
      : 'Scan your pull requests too: each one checks the files it changes.');
  }
  return items.length ? { items, next } : null;
}

function verdictText(
  status: ReportStatus,
  kind: ScanKind,
  issues: ReportIssue[],
  failedChecks: FailedCheck[],
  limits: ScanLimits,
  progress: ProjectScanProgress | null = null,
): { badge: string; headline: string } {
  const act = kind === 'pr' ? 'merge' : kind === 'paste' ? 'use this code' : 'ship';
  if (status === 'fail') {
    const badge = kind === 'pr' ? "Don't merge yet" : kind === 'paste' ? "Don't use this code yet" : "Don't ship yet";
    const n = issues.length;
    if (!n) return { badge, headline: 'A problem was flagged without details. Scan again to get them.' };
    const now = issues.filter(i => i.tier === 'now').length;
    const found = `${n === 1 ? '1 problem' : `${n} problems`} found.`;
    const next = now === 0
      ? `Fix ${n === 1 ? 'it' : 'them'} before you ${act}.`
      : now === n
        ? `${n === 1 ? 'It needs' : 'All of them need'} fixing before you ${act}.`
        : `${now} ${now === 1 ? 'needs' : 'need'} fixing before you ${act}.`;
    return { badge, headline: `${found} ${next}` };
  }
  if (status === 'nothing') {
    if (limits.nothingToCheck === 'env_no_secrets') {
      return { badge: 'Nothing to check', headline: 'Only settings files (.env) changed, and we found no secret keys in them.' };
    }
    const headline = kind === 'pr' ? 'This PR changes no code (only docs, images or other files), so there was nothing to check.'
      : kind === 'project' ? 'We found no code in this project to check.'
      : kind === 'paste' ? 'The pasted text has no code in it, only comments or blank lines.'
      : 'These files have no code in them to check.';
    return { badge: 'Nothing to check', headline };
  }
  if (status === 'pass') {
    return {
      badge: kind === 'pr' ? 'Safe to merge' : kind === 'paste' ? 'Looks safe' : 'Safe to ship',
      headline: 'No security problems found.',
    };
  }
  // Not verified: say why, most pressing reason first. The bullets under the verdict give the rest.
  const badge = "Couldn't fully check";
  if (issues.length) {
    return { badge, headline: `We found ${issues.length === 1 ? '1 possible problem' : `${issues.length} possible problems`} but couldn't confirm ${issues.length === 1 ? 'it' : 'them'}. Scan again to finish.` };
  }
  if (failedChecks.length) {
    return { badge, headline: "Part of the scan couldn't finish. Scan again to complete it." };
  }
  if (limits.quickCheckOnly) {
    return { badge, headline: "Only a quick check ran, so we can't call this safe yet. Scan again for the full check." };
  }
  if (limits.unseen.length) {
    return { badge, headline: 'Whether this is safe depends on code that wasn\'t included.' };
  }
  if (limits.unconfirmed) {
    return { badge, headline: "We spotted a possible problem but couldn't confirm it from this code." };
  }
  if (limits.unreadFiles) {
    return { badge, headline: "Some of your code is in a language we can't read yet, so we can't call it safe." };
  }
  if (limits.notCheckedFiles) {
    if (kind === 'project' && progress?.pendingFiles) {
      return { badge, headline: `${progress.checkedFiles} of ${progress.totalFiles} files checked so far. Scan the pending files to finish.` };
    }
    return { badge, headline: kind === 'pr' ? 'This PR is too big to check in one scan.' : 'This project is bigger than one scan can read, so part of it wasn\'t checked.' };
  }
  return { badge, headline: "We couldn't confirm this code is safe from what we could see." };
}

/**
 * Builds the whole results model.
 * @param verdict the verdict already decided for this report (never changed here)
 * @param findings every finding, security and other, as the views normalize them
 */
export function buildReportModel(
  report: any,
  findings: any[],
  verdict: 'PASS' | 'FAIL' | 'NOT_VERIFIED',
  ctx: ReportContext
): ReportModel {
  const issues = buildIssues(findings);
  const otherNotes = (Array.isArray(findings) ? findings : [])
    .filter((f) => f !== null && typeof f === 'object' && !isSecurity(f));
  const failedChecks = getFailedChecks(report);
  const scanLimits = readLimits(report);
  const status: ReportStatus = verdict === 'FAIL' ? 'fail'
    : verdict === 'PASS' ? (scanLimits.nothingToCheck && issues.length === 0 ? 'nothing' : 'pass')
    : 'unverified';
  const progress = ctx.kind === 'project' ? readProjectProgress(report?.projectScan) : null;
  const { badge, headline } = verdictText(status, ctx.kind, issues, failedChecks, scanLimits, progress);
  const fix = buildFixPlan(issues, ctx.kind);

  return {
    status,
    verdict,
    kind: ctx.kind,
    badge,
    headline,
    scopeLabel: ctx.scopeLabel || null,
    issues,
    otherNotes,
    impact: buildImpact(report, issues),
    fix,
    urgent: urgentSecretLine(issues),
    failedChecks,
    // The bullets under the verdict already say what was missing: no second, general line then.
    caveat: ctx.kind === 'paste' && status !== 'nothing' && !scanLimits.unseen.length
      ? "We only saw this code. Problems that depend on the rest of your app (like login checks) can't be confirmed here."
      : null,
    limits: status === 'nothing' ? null : buildLimitsView(scanLimits, ctx.kind, progress),
    languages: status === 'nothing' ? [] : getReportLanguages(report, findings, ctx.kind),
    projectProgress: progress,
    fileLink: ctx.fileLink,
  };
}

/** The alert near the verdict when a secret leaked, naming the secrets the detector found. */
function urgentSecretLine(issues: ReportIssue[]): string | null {
  const leaked = issues.filter(i => i.key === 'secret');
  if (!leaked.length) return null;
  const named = leaked.filter(i => i.secret).map(i => i.secret!);
  const what = named.length && named.length === leaked.length ? leakedList(named) : 'leaked secret key';
  return `Replace your ${what}. Fixing the code doesn't stop someone who already copied it.`;
}

const LANGUAGE_BY_EXT: Record<string, string> = {
  js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript',
  py: 'Python', go: 'Go', java: 'Java', cs: 'C#', php: 'PHP', rb: 'Ruby',
  c: 'C', h: 'C', cpp: 'C++', hpp: 'C++', vue: 'Vue', svelte: 'Svelte', astro: 'Astro', html: 'HTML', htm: 'HTML',
};

/**
 * Languages of the scanned code: as the scanner reported them; for pasted code from older scans,
 * from the name the pasted code was given (snippet.py), which comes from its detected language.
 */
export function getReportLanguages(report: any, findings: any[], kind: ScanKind): string[] {
  if (Array.isArray(report?.languages)) {
    return report.languages.filter((l: unknown): l is string => typeof l === 'string' && l.trim() !== '').slice(0, 3);
  }
  if (kind !== 'paste') return [];
  const file = (findings || []).map(f => f?.primaryLocation?.file || f?.file).find((f: unknown) => typeof f === 'string' && f);
  const ext = typeof file === 'string' ? file.split('.').pop()?.toLowerCase() : undefined;
  const lang = ext ? LANGUAGE_BY_EXT[ext] : undefined;
  return lang ? [lang] : [];
}

/** "PR #42 "Add checkout"", "Whole project · main" or the upload's name. */
export function getScopeLabel(report: any, kind: ScanKind, fallbackName?: string | null): string | null {
  const pr = report?.pullRequest;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
  if (kind === 'project') {
    // A project scanned in parts, now done: say so, as the box about pending files is gone.
    const progress = readProjectProgress(report?.projectScan);
    const parts = progress && progress.batch > 1 && progress.pendingFiles === 0
      ? ` · ${progress.checkedFiles} files, in ${progress.batch} parts`
      : '';
    return `Whole project${text(pr?.branch) ? ` · ${pr.branch}` : ''}${parts}`;
  }
  if (kind === 'pr') {
    const rawNum = pr?.number ?? report?.repository?.prNumber ?? report?.prNumber;
    const num = typeof rawNum === 'number' || typeof rawNum === 'string' ? rawNum : null;
    const title = text(pr?.title) || text(report?.prTitle);
    if (num && title) return `PR #${num} "${title}"`;
    if (num) return `PR #${num}`;
    return title || null;
  }
  if (kind === 'paste') return 'Pasted code';
  return fallbackName || null;
}

// ─── Markdown export ─────────────────────────────────────────────────────────

/** Shown with a pass: honest about limits without saying what the scan covers. */
export const PASS_DISCLAIMER = 'No scan can promise code is 100% safe. Scan again after big changes.';

function fence(code: string, lang = ''): string {
  const ticks = code.includes('```') ? '````' : '```';
  return `${ticks}${lang}\n${code}\n${ticks}`;
}

/** Markdown with the same sections as the screen, plus the code quality notes, for the download button. */
export function buildReportMarkdown(model: ReportModel, targetName: string, generatedAt?: string | null): string {
  const lines: string[] = [];
  const date = generatedAt ? new Date(generatedAt) : new Date();
  const dateStr = isNaN(date.getTime()) ? '' : date.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const verdictLabel = model.verdict === 'NOT_VERIFIED' ? 'NOT VERIFIED' : model.verdict;

  lines.push('# Cody security report', '');
  const scope = model.scopeLabel && model.scopeLabel !== targetName ? ` · ${model.scopeLabel}` : '';
  const langs = model.languages.length ? ` · ${model.languages.join(', ')}` : '';
  lines.push(`**Scanned:** \`${targetName}\`${scope}${langs}${dateStr ? ` · ${dateStr}` : ''}  `);
  lines.push(model.status === 'nothing' ? `**Verdict:** ${model.badge}  ` : `**Verdict:** ${verdictLabel} · ${model.badge}  `);
  lines.push(`**${model.headline}**`, '');
  if (model.urgent) lines.push(`> **Do this first, yourself:** ${model.urgent}`, '');
  const incomplete = describeFailedChecks(model.failedChecks);
  if (incomplete) lines.push(`> ⚠️ ${incomplete}`, '');
  if (model.limits) {
    lines.push("**What we couldn't check**", '');
    model.limits.items.forEach(item => lines.push(`- ${item}`));
    if (model.limits.next) lines.push('', `**Next:** ${model.limits.next}`);
    lines.push('');
  }
  if (model.caveat) lines.push(`> ${model.caveat}`, '');

  if (model.issues.length) {
    lines.push(`## Issues found (${model.issues.length})`, '');
    for (const issue of model.issues) {
      lines.push(`### ${issue.n}. [${TIER_LABEL[issue.tier]}] ${issue.title}`);
      lines.push(`<sub>${issue.tag}</sub>`, '');
      if (issue.why) lines.push(issue.why, '');
      const loc = issue.file ? `${issue.file}${issue.line ? `, line ${issue.line}` : ''}` : issue.line ? `Line ${issue.line}` : null;
      if (loc) lines.push(`\`${loc}\``);
      if (issue.alsoAt.length) lines.push('', `Same problem in ${issue.alsoAt.length} more ${issue.alsoAt.length === 1 ? 'place' : 'places'}: ${issue.alsoAt.join(', ')}`);
      if (issue.quoteNotFound) lines.push('', `> **Note:** ${QUOTE_NOT_FOUND_NOTE}`);
      if (issue.snippet) lines.push('', fence(issue.snippet, fenceLanguageForFile(issue.file)));
      lines.push('');
    }
  }

  if (model.impact) {
    lines.push('## What this means for you', '');
    model.impact.paragraphs.forEach(p => lines.push(p.lead ? `**${p.lead}.** ${impactText({ ...p, lead: null })}` : impactText(p), ''));
    if (model.impact.more > 0) lines.push(`Plus ${model.impact.more} more ${model.impact.more === 1 ? 'issue' : 'issues'} listed above.`, '');
    if (model.impact.bottomLine) lines.push(`**Bottom line:** ${model.impact.bottomLine}`, '');
  }

  if (model.fix) {
    lines.push('## Fix prompt', '');
    lines.push('Paste this into your AI coding tool (Cursor, Lovable, Claude, v0…).', '');
    lines.push(fence(model.fix.prompt, 'text'), '');
    if (model.fix.humanTasks.length) {
      lines.push('## Things only you can do', '', "Your AI tool can't do these for you.", '');
      for (const task of model.fix.humanTasks) {
        lines.push(`**${task.title}**  `);
        if (task.why) lines.push(`_${task.why}_`);
        lines.push('');
        task.steps.forEach(step => lines.push(`- [ ] ${step}`));
        lines.push('');
      }
    }
  }

  if (model.otherNotes.length) {
    lines.push(`## Code tidiness notes (${model.otherNotes.length})`, '', "These aren't security problems and don't affect the verdict.", '');
    for (const note of model.otherNotes) {
      const file = note.primaryLocation?.file || note.file;
      const line = note.primaryLocation?.line || note.line;
      const loc = file ? ` \`${file}${line ? `:${line}` : ''}\`` : '';
      lines.push(`- ${getCleanIssueName(note)}${loc}: ${sentences(note.description || note.message || '')}`);
    }
    lines.push('');
  }

  if (model.status !== 'nothing') lines.push(model.status === 'pass' ? PASS_DISCLAIMER : 'No scan can promise code is 100% safe.', '');
  return lines.join('\n');
}
