/**
 * Report summary model: turns a scan report into the four blocks the results view shows.
 *
 *   1. Verdict     - badge and one-line headline. From the existing verdict, never written by AI.
 *   2. Issues      - one numbered item per security finding: plain title, one-line why, file:line, code.
 *   3. Story       - ONE "what could happen" for the whole scan, built from fixed plain-English
 *                    sentences. Issues are told as one chain only when they put the same thing at risk;
 *                    otherwise they are listed as separate risks, so the story never invents a link.
 *   4. Fix prompt  - ONE prompt to paste into an AI coding tool, split into parts when it would be
 *                    too long to apply safely, plus the steps a coding tool cannot do.
 *
 * Reports never name Cody's checks or say how many there are: that would show what the scan
 * does not look for.
 *
 * Pure functions with no AI call and no network: the same report always gives the same text.
 */
import {
  type ImpactKey,
  getCategoryFromRule,
  getCleanIssueName,
  getImpactKey,
  getFailedChecks,
  describeFailedChecks,
  getFindingCode,
  getRealWorldScenario,
  QUOTE_NOT_FOUND_NOTE,
  type FailedCheck,
} from './findingsGrouping';
import { fenceLanguageForFile } from './pastedCodeLanguage';

// ─── Plain-English text per kind of problem ─────────────────────────────────

type Asset = 'money' | 'accounts' | 'data' | 'server' | 'availability' | 'recon';

interface PlainIssue {
  /** Issue title: what goes wrong, at most about 8 words. */
  title: string;
  /** Verdict headline when this is the worst issue, at most about 15 words. */
  headline: string;
  /** One sentence for the story, without a final period (issue numbers are added after it). */
  risk: string;
  /** What is at risk, to decide whether issues belong in one story and to write the bottom line. */
  assets: Asset[];
  /** Fix prompt: title of the fix. */
  fixTitle: string;
  /** Fix prompt: a check the user or the coding tool can run. */
  doneWhen: string;
  /** Default change when the finding has no suggestion of its own. */
  change: string;
}

export const PLAIN_ISSUES: Record<ImpactKey, PlainIssue> = {
  plaintext: {
    title: 'Passwords are stored in readable form',
    headline: 'Passwords are stored where anyone with the database can read them.',
    risk: 'Anyone who gets a copy of your database, through a leak, a backup or an insider, can read every password and log in as your users',
    assets: ['accounts', 'data'],
    fixTitle: 'Store passwords hashed, never readable',
    doneWhen: 'new passwords are saved as bcrypt or argon2 hashes, and login still works.',
    change: 'Hash passwords with bcrypt or argon2 before saving them, and compare with the library\'s verify function at login.',
  },
  predictable: {
    title: 'Secret tokens can be guessed',
    headline: 'Someone could guess tokens like reset links and take over accounts.',
    risk: 'Someone works out how your tokens are made and guesses valid ones, such as a password-reset link, to take over accounts',
    assets: ['accounts'],
    fixTitle: 'Make tokens with a secure random source',
    doneWhen: 'tokens come from crypto.randomBytes or crypto.randomUUID (or your platform\'s secure equivalent).',
    change: 'Generate the token with a cryptographically secure random function instead of Math.random, dates or hashes of user data.',
  },
  noExpiry: {
    title: 'Login tokens never expire',
    headline: 'A leaked login token would keep working forever.',
    risk: 'A login token that leaks once keeps working forever, even after the user changes their password',
    assets: ['accounts'],
    fixTitle: 'Make login tokens expire',
    doneWhen: 'tokens carry an expiry time and expired tokens are rejected.',
    change: 'Give every login token a short expiry time and reject expired tokens.',
  },
  accessControl: {
    title: "Users can reach other users' data",
    headline: "Signed-in users can reach other users' data.",
    risk: "Someone signs up, changes an ID in a request, and reads or changes other people's records",
    assets: ['data'],
    fixTitle: 'Check that the record belongs to the signed-in user',
    doneWhen: "requesting another user's record returns 403 or 404.",
    change: "Get the signed-in user from the session (return 401 if there is none) and only return or change records that belong to that user.",
  },
  cors: {
    title: 'Any website can call your API',
    headline: "Any website could call your API using your visitors' logins.",
    risk: 'A malicious website your users visit can call your API from their browser and read the answers',
    assets: ['data'],
    fixTitle: 'Only allow your own site to call your API',
    doneWhen: 'requests from websites not on your list get no CORS headers.',
    change: 'Replace the wildcard CORS origin with an explicit list of your own site addresses.',
  },
  infoLeak: {
    title: 'Errors reveal how your app works inside',
    headline: 'Error messages give away details about how your app works inside.',
    risk: 'Error messages show internal details that help someone plan a sharper attack',
    assets: ['recon'],
    fixTitle: 'Hide internal details in error responses',
    doneWhen: 'users see a short generic error; full details only go to server logs.',
    change: 'Return a short generic error message to the user and send the full error (stack trace, query, paths) only to server logs.',
  },
  enumeration: {
    title: 'Anyone can check who has an account',
    headline: 'Anyone can find out which emails have an account.',
    risk: 'Someone tests a list of emails to find your real users, then targets them with password guessing or phishing',
    assets: ['accounts'],
    fixTitle: 'Answer the same way whether or not an account exists',
    doneWhen: 'login and password-reset responses look the same for known and unknown emails.',
    change: 'Use the same message and status code for "wrong password" and "no such account", and for password resets.',
  },
  cleartext: {
    title: 'Data travels without encryption',
    headline: 'Passwords and data travel unencrypted and can be read on the way.',
    risk: 'Anyone on the same network, like public Wi-Fi, can read or change data on its way, including passwords',
    assets: ['accounts', 'data'],
    fixTitle: 'Send data over HTTPS only',
    doneWhen: 'no http:// addresses remain for API calls or logins.',
    change: 'Use https:// for every request that carries logins or user data.',
  },
  clientStorage: {
    title: 'Login tokens are stored where scripts can read them',
    headline: "A single bad script could steal your users' login tokens.",
    risk: 'Any script that sneaks onto the page can copy the stored login token and act as the user',
    assets: ['accounts'],
    fixTitle: 'Keep login tokens out of browser storage',
    doneWhen: 'the token lives in an httpOnly, secure cookie, not in localStorage or sessionStorage.',
    change: 'Store the login token in an httpOnly, secure, SameSite cookie set by the server instead of localStorage.',
  },
  jwt: {
    title: 'Login tokens can be faked',
    headline: 'Someone could fake a login token and act as any user, even an admin.',
    risk: "Someone edits their own login token, for example to say they're an admin, and your app believes it",
    assets: ['accounts', 'data'],
    fixTitle: "Verify every login token's signature",
    doneWhen: "a token with an edited payload, or with the 'none' algorithm, is rejected.",
    change: "Verify the token's signature with your secret and a fixed algorithm (jwt.verify, not jwt.decode) before trusting anything in it.",
  },
  weakHash: {
    title: 'Passwords use weak scrambling',
    headline: "A database leak would expose your users' real passwords.",
    risk: 'If your database leaks, the weakly scrambled passwords can be turned back into real passwords within hours',
    assets: ['accounts'],
    fixTitle: 'Hash passwords with bcrypt or argon2',
    doneWhen: 'new passwords use bcrypt or argon2 and existing users can still log in.',
    change: 'Replace MD5/SHA-1 password hashing with bcrypt or argon2; re-hash each user\'s password on their next successful login.',
  },
  sql: {
    title: 'Database queries can be hijacked',
    headline: 'Someone could read, change or delete everything in your database.',
    risk: 'Someone types crafted text into a form and makes your database hand over, change or delete any data',
    assets: ['data'],
    fixTitle: 'Use parameterized database queries',
    doneWhen: 'user input is passed as query parameters, never pasted into the SQL text.',
    change: 'Pass user input as query parameters (placeholders) instead of building the SQL string from it.',
  },
  xss: {
    title: 'User content can run code in browsers',
    headline: "Content from one user can take over other users' accounts.",
    risk: "Someone hides a script in content your app shows to others, and it runs in their browsers and takes over their sessions",
    assets: ['accounts', 'data'],
    fixTitle: 'Show user content as text, not HTML',
    doneWhen: 'content containing <script>alert(1)</script> appears as plain text.',
    change: 'Render user content as plain text. If HTML formatting is really needed, clean it with DOMPurify first.',
  },
  traversal: {
    title: 'File paths can escape their folder',
    headline: 'Someone could read files on your server, including your secrets.',
    risk: 'Someone asks for a file path like ../../.env and reads files they should never see, such as your secrets',
    assets: ['data'],
    fixTitle: 'Keep file access inside its folder',
    doneWhen: 'a path containing ../ is rejected.',
    change: 'Resolve the requested path against the allowed folder and reject it if the result is outside that folder.',
  },
  ssrf: {
    title: 'Your server can be told to fetch any URL',
    headline: 'Your server can be tricked into reaching private systems.',
    risk: 'Someone makes your server fetch internal addresses, exposing private services and cloud credentials',
    assets: ['data'],
    fixTitle: 'Only fetch URLs from an allowed list',
    doneWhen: 'requests to internal or unlisted addresses are refused.',
    change: 'Only fetch URLs whose host is on an explicit allow list, and block private and internal addresses.',
  },
  command: {
    title: 'Input can run commands on your server',
    headline: 'Someone could run their own commands on your server.',
    risk: 'Someone sends input that runs their own commands on your server, giving them full control',
    assets: ['server', 'data'],
    fixTitle: 'Never run user input as code or commands',
    doneWhen: 'user input never reaches eval, exec, a shell or new Function.',
    change: 'Remove eval/exec on user input. Call the needed function directly, or pass arguments as an array without a shell.',
  },
  secret: {
    title: 'A secret key is in your code',
    headline: 'Anyone who sees your code can use your secret key.',
    risk: 'Someone finds the secret key in your code and uses it on your account with that service',
    assets: ['money', 'data'],
    fixTitle: 'Move the secret key out of the code',
    doneWhen: 'the key is read from an environment variable and no longer appears in any file.',
    change: 'Read the key from an environment variable on the server instead. Browser code must never hold a secret key.',
  },
  nonceReuse: {
    title: 'Encrypted data reuses the same nonce',
    headline: 'Your encrypted data could be read or faked.',
    risk: 'Someone who gets a copy of the encrypted data compares values to read them, or makes fake ones the app accepts',
    assets: ['data'],
    fixTitle: 'Use a fresh random nonce for every encryption',
    doneWhen: 'each encryption uses a new random nonce, so no two encrypted values share one.',
    change: 'Generate a new random nonce (IV) for every encryption with a secure random source. Decryption needs that nonce: if it is not already saved with the encrypted value, save it there.',
  },
  dos: {
    title: 'Some inputs can freeze your app',
    headline: 'Crafted input could take your app offline.',
    risk: 'Someone sends specially crafted input that ties up your server and takes the app down',
    assets: ['availability'],
    fixTitle: 'Limit the size and cost of user input',
    doneWhen: 'oversized or tricky input is rejected quickly.',
    change: 'Limit input size and avoid regular expressions or loops whose cost grows with attacker-controlled input.',
  },
};

const BOTTOM_LINE: Array<[Asset, string]> = [
  ['money', 'surprise bills or money taken'],
  ['accounts', 'user accounts taken over'],
  ['data', 'private data exposed'],
  ['server', 'your server taken over'],
  ['availability', 'your app knocked offline'],
];

// ─── Types ───────────────────────────────────────────────────────────────────

export type Tier = 'now' | 'soon' | 'look';
export type ScanKind = 'pr' | 'project' | 'upload' | 'paste';
export type ReportStatus = 'fail' | 'pass' | 'unverified';

export const TIER_LABEL: Record<Tier, string> = { now: 'Fix now', soon: 'Fix soon', look: 'Worth a look' };

export interface ReportIssue {
  /** Number shown in the list and used in the story, starting at 1. */
  n: number;
  tier: Tier;
  key?: ImpactKey;
  title: string;
  why: string;
  file: string | null;
  line: number | null;
  /** Offending code with anything that looks like a live secret masked: the real file lines ("12| code") when the scanner gave them. */
  snippet: string | null;
  /** What could happen, as the scanner wrote it for this code (or stock text for its kind); null when there is none. */
  impact: string | null;
  /** The scanner quoted code that is not in the file: the finding needs a look by hand. */
  quoteNotFound: boolean;
  /** The scanner's own name for the issue, for the technical details. */
  technicalName: string;
  finding: any;
}

export interface RiskStory {
  /** single: one issue. linked: one chain (the issues put the same thing at risk). separate: a list. */
  mode: 'single' | 'linked' | 'separate';
  intro: string | null;
  lines: string[];
  bottomLine: string | null;
  /** Issues not covered by the story. */
  more: number;
}

/** Something only the user can do, as a title and one bullet per step. */
export interface HumanTask {
  title: string;
  /** Short reason, shown under the title. */
  why: string | null;
  steps: string[];
}

export interface FixPlan {
  /** One prompt per part; more than one when the fixes would be too many to apply safely at once. */
  parts: string[];
  /** Tasks no coding tool can do (replacing a leaked key). */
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
  headline: string;
  scopeLabel: string | null;
  issues: ReportIssue[];
  /** Code quality, style and performance notes: never in the verdict, story or fix prompt. */
  otherNotes: any[];
  story: RiskStory | null;
  fix: FixPlan | null;
  /** Checks that didn't finish. Only used to say the scan is incomplete; never shown by name. */
  failedChecks: FailedCheck[];
  /** A line on what this scan could not see (pasted code). */
  caveat: string | null;
  fileLink?: ReportContext['fileLink'];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** Fix-prompt limits per part: beyond these, coding tools tend to drop or botch fixes. */
export const MAX_FIXES_PER_PART = 5;
export const MAX_FILES_PER_PART = 3;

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
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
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
  return out;
}

function firstSentence(text: string, max = 220): string {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const m = clean.match(/^.+?[.!?](?=\s|$)/);
  const sentence = m ? m[0] : clean;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).replace(/[,;:\s]+$/, '')}…`;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items[0] || '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function getSnippet(finding: any): string | null {
  const raw = getFindingCode(finding);
  if (!raw || typeof raw !== 'string' || !raw.trim()) return null;
  // Trim shared indentation and blank edges so the proof reads cleanly.
  const lines = raw.replace(/\t/g, '  ').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const indent = Math.min(...lines.filter(l => l.trim()).map(l => l.match(/^ */)![0].length));
  return maskSecrets(lines.map(l => l.slice(indent)).join('\n'));
}

function isSecurity(finding: any): boolean {
  return (finding?.category || getCategoryFromRule(finding?.rule)) === 'security';
}

/** Kind of scan, from the report and the workflow or stored review type. */
export function getScanKind(report: any, workflowOrReviewType?: string | null): ScanKind {
  const t = String(workflowOrReviewType || report?.reviewType || '').toLowerCase();
  if (t === 'paste' || report?.reviewType === 'paste') return 'paste';
  if (t === 'upload' || report?.reviewType === 'upload') return 'upload';
  if (report?.scope === 'project' || report?.pullRequest?.scope === 'project') return 'project';
  if (['github', 'gitlab', 'bitbucket', 'azure'].includes(t)) return 'pr';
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

// ─── Issues ──────────────────────────────────────────────────────────────────

export function buildIssues(findings: any[]): ReportIssue[] {
  const security = (findings || []).filter(isSecurity);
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
    const line = Number(finding.primaryLocation?.line || finding.line) || null;
    return {
      n: i + 1,
      tier,
      key,
      title: key ? PLAIN_ISSUES[key].title : technicalName,
      why: firstSentence(description) || (key ? capitalize(PLAIN_ISSUES[key].risk) + '.' : ''),
      file: finding.primaryLocation?.file || finding.file || null,
      line,
      snippet: getSnippet(finding),
      impact: maskSecrets(getRealWorldScenario(finding)) || null,
      quoteNotFound: finding.quoteNotFound === true,
      technicalName,
      finding,
    };
  });
}

// ─── Story ───────────────────────────────────────────────────────────────────

interface IssueGroup {
  key?: ImpactKey;
  label: string;
  issues: ReportIssue[];
}

function groupIssues(issues: ReportIssue[]): IssueGroup[] {
  const groups: IssueGroup[] = [];
  const byId = new Map<string, IssueGroup>();
  for (const issue of issues) {
    const id = issue.key ? `k:${issue.key}` : `t:${issue.technicalName.toLowerCase()}`;
    let g = byId.get(id);
    if (!g) {
      g = { key: issue.key, label: issue.title, issues: [] };
      byId.set(id, g);
      groups.push(g);
    }
    g.issues.push(issue);
  }
  return groups;
}

/** What could happen, as the scanner wrote it for this code; empty when it wrote nothing. */
function scannerImpact(issue: ReportIssue): string {
  const own = [issue.finding?.impact, issue.finding?.scenario].find(t => typeof t === 'string' && t.trim());
  return own ? maskSecrets(own.trim()) : '';
}

function groupAssets(g: IssueGroup): Asset[] {
  return g.key ? PLAIN_ISSUES[g.key].assets : [];
}

/** True when every group shares something at risk with another, so one chain is honest. */
function groupsConnected(groups: IssueGroup[]): boolean {
  if (groups.length < 2) return true;
  const linked = (a: IssueGroup, b: IssueGroup) => {
    const aa = groupAssets(a), bb = groupAssets(b);
    if (!aa.length || !bb.length) return false;
    // Leaked internal details help plan any other attack.
    if (aa.includes('recon') || bb.includes('recon')) return true;
    return aa.some(x => bb.includes(x));
  };
  const seen = new Set<number>([0]);
  const queue = [0];
  while (queue.length) {
    const i = queue.shift()!;
    groups.forEach((g, j) => {
      if (!seen.has(j) && linked(groups[i], g)) { seen.add(j); queue.push(j); }
    });
  }
  return seen.size === groups.length;
}

function refs(g: IssueGroup): string {
  return g.issues.map(i => `[${i.n}]`).join('');
}

/** At most this many kinds of problem go in the story; the rest are counted. */
export const MAX_STORY_GROUPS = 3;

export function buildRiskStory(issues: ReportIssue[]): RiskStory | null {
  if (!issues.length) return null;
  const urgent = issues.filter(i => i.tier !== 'look');
  const pool = urgent.length ? urgent : issues;
  // Each line comes from the issue's own text: what the scanner wrote about this code first, then our
  // plain text for its kind. An issue with neither is left out of the story rather than guessed at.
  const sentence = (g: IssueGroup): string => {
    const own = g.issues.map(scannerImpact).find(Boolean) || (g.key ? '' : g.issues.map(i => i.impact).find(Boolean));
    if (own) return capitalize(firstSentence(own).replace(/[.!?…]+$/, ''));
    return g.key ? capitalize(PLAIN_ISSUES[g.key].risk) : '';
  };
  const groups = groupIssues(pool).filter(g => sentence(g)).slice(0, MAX_STORY_GROUPS);
  if (!groups.length) return null;
  const covered = groups.reduce((n, g) => n + g.issues.length, 0);
  const more = issues.length - covered;

  const assets = new Set<Asset>();
  groups.forEach(g => groupAssets(g).forEach(a => assets.add(a)));
  const harms = BOTTOM_LINE.filter(([a]) => assets.has(a)).map(([, text]) => text);
  const bottomLine = harms.length
    ? `Bottom line: ${joinList(harms)}.`
    : assets.has('recon') ? 'Bottom line: it makes other attacks easier to plan.' : null;

  if (groups.length === 1) {
    return { mode: 'single', intro: null, lines: [`${sentence(groups[0])} ${refs(groups[0])}.`], bottomLine, more };
  }

  if (groupsConnected(groups)) {
    const lines = groups.map((g, i) => {
      let s = sentence(g);
      if (i > 0 && s.startsWith('Someone ')) {
        const rest = s.slice('Someone '.length);
        s = i === 1 ? `The same person ${rest}` : `Finally, the same person ${rest}`;
      }
      return `${s} ${refs(g)}.`;
    });
    return { mode: 'linked', intro: null, lines, bottomLine, more };
  }

  return {
    mode: 'separate',
    intro: 'These are separate problems, each risky on its own:',
    lines: groups.map(g => `${sentence(g)} ${refs(g)}.`),
    bottomLine,
    more,
  };
}

// ─── Fix prompt ──────────────────────────────────────────────────────────────

interface FixItem {
  title: string;
  issues: ReportIssue[];
  change: string;
  doneWhen: string;
  files: string[];
}

function trimSuggestion(text: string, max = 700): string {
  const clean = String(text || '').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('.\n'));
  return end > 200 ? cut.slice(0, end + 1) : `${cut.trimEnd()}…`;
}

function buildFixItems(issues: ReportIssue[]): FixItem[] {
  return groupIssues(issues).map(g => {
    const plain = g.key ? PLAIN_ISSUES[g.key] : undefined;
    const own = g.issues.map(i => i.finding.suggestion || i.finding.remediation).find(s => typeof s === 'string' && s.trim());
    let change = maskSecrets(trimSuggestion(own || plain?.change || 'Fix the problem described in the quoted code.'));
    if (g.issues.length > 1) change += ' Apply the same fix at each place listed.';
    const files = Array.from(new Set(g.issues.map(i => i.file || 'the code')));
    return {
      title: plain ? plain.fixTitle : `Fix: ${g.issues[0].technicalName}`,
      issues: g.issues,
      change,
      doneWhen: plain ? plain.doneWhen : 'the problem described above is gone and the app still builds.',
      files,
    };
  });
}

/** Splits fixes into parts of at most MAX_FIXES_PER_PART fixes and MAX_FILES_PER_PART files. */
export function splitIntoParts<T extends { files: string[] }>(items: T[]): T[][] {
  const parts: T[][] = [];
  let current: T[] = [];
  let files = new Set<string>();
  for (const item of items) {
    const nextFiles = new Set([...files, ...item.files]);
    if (current.length && (current.length >= MAX_FIXES_PER_PART || nextFiles.size > MAX_FILES_PER_PART)) {
      parts.push(current);
      current = [];
      files = new Set();
    }
    current.push(item);
    item.files.forEach(f => files.add(f));
  }
  if (current.length) parts.push(current);
  return parts;
}

function indent(text: string, pad: string): string {
  return text.split('\n').map(l => (l ? pad + l : l)).join('\n');
}

const NUMBERED_LINE = /^(\d+)\| ?/;

/**
 * Up to maxLines of the issue's code for the fix prompt. When the snippet is real numbered file
 * lines ("12| code"), the lines around the flagged line are taken, so the spot itself is always in.
 */
function codeLines(snippet: string | null, maxLines = 3, line: number | null = null): string | null {
  if (!snippet) return null;
  const lines = snippet.split('\n');
  let start = 0;
  if (line && lines.every(l => NUMBERED_LINE.test(l))) {
    const at = lines.findIndex(l => Number(l.match(NUMBERED_LINE)![1]) === line);
    if (at >= 0) start = Math.max(0, Math.min(at - Math.floor((maxLines - 1) / 2), lines.length - maxLines));
  }
  const shown = lines.slice(start, start + maxLines);
  return `${start > 0 ? '…\n' : ''}${shown.join('\n')}${start + maxLines < lines.length ? '\n…' : ''}`;
}

/** The flagged line's code, without its line number, for one-line mentions. */
function flaggedLine(issue: ReportIssue): string | null {
  if (!issue.snippet) return null;
  const lines = issue.snippet.split('\n');
  const own = issue.line ? lines.find(l => Number(l.match(NUMBERED_LINE)?.[1]) === issue.line) : undefined;
  const pick = own ?? lines.find(l => l.replace(NUMBERED_LINE, '').trim());
  return pick ? pick.replace(NUMBERED_LINE, '').trim() || null : null;
}

function locationLabel(issue: ReportIssue, kind: ScanKind): string {
  const file = issue.file || (kind === 'paste' ? 'pasted code' : 'the code');
  return issue.line ? `${file} (line ${issue.line})` : file;
}

function renderItem(item: FixItem, index: number, kind: ScanKind): string {
  const out: string[] = [`${index}) ${item.title}`];
  if (item.issues.length === 1) {
    const issue = item.issues[0];
    out.push(`   File: ${locationLabel(issue, kind)}`);
    const code = codeLines(issue.snippet, 3, issue.line);
    if (code) out.push('   Current code:', indent(code, '     '));
    if (issue.quoteNotFound) out.push(`   Note: ${QUOTE_NOT_FOUND_NOTE}`);
  } else {
    out.push('   Same problem in these places:');
    for (const issue of item.issues) {
      const first = flaggedLine(issue);
      out.push(`   - ${locationLabel(issue, kind)}${first ? `: ${first}` : ''}${issue.quoteNotFound ? ' (check this one by hand: its quoted code was not found in the file)' : ''}`);
    }
  }
  out.push(`   Change: ${indent(item.change, '   ').trimStart()}`);
  out.push(`   Done when: ${item.doneWhen}`);
  return out.join('\n');
}

function renderPart(items: FixItem[], part: number, parts: number, kind: ScanKind): string {
  const total = items.length;
  const head: string[] = [
    `Fix ${total} security ${total === 1 ? 'issue' : 'issues'} in this project. Make ONLY the changes below.`,
    "Don't refactor, rename, restyle or touch unrelated code.",
    'Line numbers are from before your edits; use the quoted code to find each spot.',
  ];
  if (items.some(item => item.issues.some(i => i.snippet && NUMBERED_LINE.test(i.snippet)))) {
    head.push('In "Current code", the number before "|" is the line number, not part of the code.');
  }
  if (parts > 1) head.push(`This is part ${part} of ${parts}. Do only these fixes now; I'll send the rest after.`);
  if (kind === 'pr') head.push('These issues are in the changes on my current branch.');
  if (kind === 'paste') head.push('The quoted code comes from a snippet I had checked; find these lines in my project.');

  const body = items.map((item, i) => renderItem(item, i + 1, kind)).join('\n\n');
  const rules = [
    'Rules',
    '- Fix in the order listed. Make sure the app still builds after each fix.',
    "- Don't add new packages unless a fix above names one.",
    "- If a fix needs a decision I haven't given you, stop and ask me.",
    '- When finished, list each file you changed, with one line on what changed.',
  ];
  return `${head.join('\n')}\n\n${body}\n\n${rules.join('\n')}`;
}

function buildHumanTasks(issues: ReportIssue[]): HumanTask[] {
  const tasks: HumanTask[] = [];
  if (issues.some(i => i.key === 'secret')) {
    const files = Array.from(new Set(issues.filter(i => i.key === 'secret').map(i => i.file).filter(Boolean))) as string[];
    const where = files.length ? ` (${files.slice(0, 3).join(', ')}${files.length > 3 ? ` and ${files.length - 3} more` : ''})` : '';
    tasks.push({
      title: `Replace the leaked secret key${where}`,
      why: "Moving the key out of the code doesn't undo the leak.",
      steps: [
        "Open that service's dashboard and create a new key.",
        'Delete the old key so it stops working.',
        "Add the new key to your hosting provider's environment variables.",
      ],
    });
  }
  if (issues.some(i => i.key === 'plaintext' || i.key === 'weakHash')) {
    tasks.push({
      title: 'Protect passwords that are already saved',
      why: 'Passwords saved before the fix stay exposed until they are changed.',
      steps: [
        'Ask your users to reset their passwords, or force a reset at their next login.',
      ],
    });
  }
  return tasks;
}

export function buildFixPlan(issues: ReportIssue[], kind: ScanKind): FixPlan | null {
  if (!issues.length) return null;
  const parts = splitIntoParts(buildFixItems(issues));
  return {
    parts: parts.map((items, i) => renderPart(items, i + 1, parts.length, kind)),
    humanTasks: buildHumanTasks(issues),
  };
}

/** Prompt for one issue only ("Copy just this fix"). */
export function buildSingleFixPrompt(issue: ReportIssue, kind: ScanKind): string {
  return buildFixPlan([issue], kind)!.parts[0];
}

// ─── Verdict ─────────────────────────────────────────────────────────────────

function verdictText(
  status: ReportStatus,
  kind: ScanKind,
  issues: ReportIssue[],
  failedChecks: FailedCheck[]
): { badge: string; headline: string } {
  if (status === 'fail') {
    const badge = kind === 'pr' ? "Don't merge yet" : kind === 'paste' ? "Don't use this code yet" : "Don't ship yet";
    const top = issues.find(i => i.key);
    if (top?.key) return { badge, headline: PLAIN_ISSUES[top.key].headline };
    if (issues.length) {
      return { badge, headline: `${issues.length === 1 ? '1 security problem needs' : `${issues.length} security problems need`} fixing first.` };
    }
    return { badge, headline: "A check flagged a problem but didn't give details. Scan again to get them." };
  }
  if (status === 'pass') {
    return {
      badge: kind === 'pr' ? 'Safe to merge' : kind === 'paste' ? 'Looks safe' : 'Safe to ship',
      headline: 'No security problems found.',
    };
  }
  const badge = "Couldn't fully check";
  if (issues.length) {
    return { badge, headline: `We found ${issues.length === 1 ? '1 possible problem' : `${issues.length} possible problems`} but couldn't confirm ${issues.length === 1 ? 'it' : 'them'}.` };
  }
  if (failedChecks.length) {
    return { badge, headline: "Part of the scan couldn't finish. Scan again to complete it." };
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
  const otherNotes = (findings || []).filter(f => !isSecurity(f));
  const failedChecks = getFailedChecks(report);
  const status: ReportStatus = verdict === 'FAIL' ? 'fail' : verdict === 'PASS' ? 'pass' : 'unverified';
  const { badge, headline } = verdictText(status, ctx.kind, issues, failedChecks);

  return {
    status,
    verdict,
    kind: ctx.kind,
    badge,
    headline,
    scopeLabel: ctx.scopeLabel || null,
    issues,
    otherNotes,
    story: buildRiskStory(issues),
    fix: buildFixPlan(issues, ctx.kind),
    failedChecks,
    caveat: ctx.kind === 'paste'
      ? "We only saw this code. Problems that depend on the rest of your app (like login checks) can't be confirmed here."
      : null,
    fileLink: ctx.fileLink,
  };
}

/** "PR #42 "Add checkout"", "Whole project · main" or the upload's name. */
export function getScopeLabel(report: any, kind: ScanKind, fallbackName?: string | null): string | null {
  const pr = report?.pullRequest;
  if (kind === 'project') return `Whole project${pr?.branch ? ` · ${pr.branch}` : ''}`;
  if (kind === 'pr') {
    const num = pr?.number ?? report?.repository?.prNumber ?? report?.prNumber;
    const title = pr?.title || report?.prTitle;
    if (num && title) return `PR #${num} "${title}"`;
    if (num) return `PR #${num}`;
    return title || null;
  }
  if (kind === 'paste') return 'Pasted code';
  return fallbackName || null;
}

// ─── Markdown export ─────────────────────────────────────────────────────────

/** Shown with a pass: honest about limits without saying what the scan covers. */
export const PASS_DISCLAIMER = "No scan can promise code is 100% safe. Scan again after big changes.";

function fence(code: string, lang = ''): string {
  const ticks = code.includes('```') ? '````' : '```';
  return `${ticks}${lang}\n${code}\n${ticks}`;
}

/** Markdown with the same four blocks as the screen, for the download button. */
export function buildReportMarkdown(model: ReportModel, targetName: string, generatedAt?: string | null): string {
  const lines: string[] = [];
  const date = generatedAt ? new Date(generatedAt) : new Date();
  const dateStr = isNaN(date.getTime()) ? '' : date.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const verdictLabel = model.verdict === 'NOT_VERIFIED' ? 'NOT VERIFIED' : model.verdict;

  lines.push('# Cody security report', '');
  lines.push(`**Scanned:** \`${targetName}\`${model.scopeLabel ? ` · ${model.scopeLabel}` : ''}${dateStr ? ` · ${dateStr}` : ''}  `);
  lines.push(`**Verdict:** ${verdictLabel} · ${model.badge}  `);
  lines.push(`**${model.headline}**`, '');
  const incomplete = describeFailedChecks(model.failedChecks);
  if (incomplete) lines.push(`> ⚠️ ${incomplete}`, '');
  if (model.caveat) lines.push(`> ${model.caveat}`, '');

  if (model.issues.length) {
    lines.push('## Issues', '');
    for (const issue of model.issues) {
      lines.push(`### ${issue.n}. [${TIER_LABEL[issue.tier]}] ${issue.title}`);
      const loc = issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}` : null;
      if (loc) lines.push(`\`${loc}\`  `);
      if (issue.why) lines.push(issue.why);
      if (issue.impact && issue.impact !== issue.why) lines.push('', `**What could happen:** ${issue.impact}`);
      if (issue.quoteNotFound) lines.push('', `> **Note:** ${QUOTE_NOT_FOUND_NOTE}`);
      if (issue.snippet) lines.push('', fence(issue.snippet, fenceLanguageForFile(issue.file)));
      const cwes = Array.isArray(issue.finding.cwes) && issue.finding.cwes.length ? ` · ${issue.finding.cwes.join(', ')}` : '';
      lines.push('', `<sub>Technical: ${issue.technicalName}${cwes}</sub>`, '');
    }
  }

  if (model.story) {
    lines.push('## What could happen', '');
    if (model.story.mode === 'separate') {
      lines.push(model.story.intro || '');
      model.story.lines.forEach(l => lines.push(`- ${l}`));
    } else {
      lines.push(model.story.lines.join(' '));
    }
    if (model.story.more > 0) lines.push('', `Plus ${model.story.more} more ${model.story.more === 1 ? 'issue' : 'issues'} listed above.`);
    if (model.story.bottomLine) lines.push('', `**${model.story.bottomLine}**`);
    lines.push('');
  }

  if (model.fix) {
    const n = model.fix.parts.length;
    model.fix.parts.forEach((part, i) => {
      lines.push(n > 1 ? `## Fix prompt, part ${i + 1} of ${n}` : '## Fix prompt', '');
      lines.push('Paste this into your AI coding tool (Cursor, Lovable, Claude, v0…).', '');
      lines.push(fence(part, 'text'), '');
    });
    if (model.fix.humanTasks.length) {
      lines.push("## Do this yourself (your AI tool can't)", '');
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
    lines.push(`## Other notes (${model.otherNotes.length})`, '', 'Code quality notes. They are not security problems and do not affect the verdict.', '');
    for (const note of model.otherNotes) {
      const file = note.primaryLocation?.file || note.file;
      const line = note.primaryLocation?.line || note.line;
      const loc = file ? ` \`${file}${line ? `:${line}` : ''}\`` : '';
      lines.push(`- ${getCleanIssueName(note)}${loc}: ${firstSentence(note.description || note.message || '')}`);
    }
    lines.push('');
  }

  if (model.status === 'pass') lines.push(PASS_DISCLAIMER, '');
  return lines.join('\n');
}
