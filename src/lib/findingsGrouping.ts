/**
 * Canonical Findings Grouping & Presentation Model for Cody
 *
 * Implements canonical rule-based grouping of security findings across all views:
 * - Live Review Report Panel (Upload, Paste, GitHub)
 * - Historical Review Detail View (Reviews history)
 *
 * Invariant: Underlying individual findings are NEVER modified, lost, or merged away.
 * Grouping is strictly a presentation-layer model.
 */

export interface FindingGroup {
  id: string;
  rule: string;
  title: string;
  category: 'security' | 'quality' | 'bestPractices' | 'performance' | 'style';
  highestSeverityRank: number;
  highestSeverityLabel: 'HIGH' | 'MEDIUM' | 'LOW';
  commonCwe: string | null;
  allCwes: string[];
  totalOccurrences: number;
  findings: any[];
}

/**
 * Returns category from rule identifier prefix
 */
export function getCategoryFromRule(rule: string = ''): 'security' | 'quality' | 'bestPractices' | 'performance' | 'style' {
  if (rule.startsWith('QUA-')) return 'quality';
  if (rule.startsWith('BP-')) return 'bestPractices';
  if (rule.startsWith('PERF-')) return 'performance';
  if (rule.startsWith('STY-')) return 'style';
  return 'security';
}

/**
 * Strips file paths, line numbers, or location suffixes from the issue title/rule
 */
export function getCleanIssueName(finding: any): string {
  let name = finding.title || finding.rule || 'Finding';
  const fileName = finding.primaryLocation?.file || finding.file;
  const lineNum = finding.primaryLocation?.line || finding.line;

  if (fileName && name.includes(fileName)) {
    const idx = name.indexOf(fileName);
    let before = name.substring(0, idx).trim();
    if (before.endsWith(':')) {
      before = before.slice(0, -1).trim();
    }
    if (before) {
      return before;
    }
  }

  name = name.replace(/:\s*([a-zA-Z0-9_\-./\\]+\.[a-zA-Z0-9]+(?::\d+)?|\d+|line\s*\d+)\s*$/i, '').trim();

  if (lineNum && name.endsWith(`:${lineNum}`)) {
    name = name.slice(0, -(String(lineNum).length + 1)).trim();
  }

  return name || finding.title || finding.rule || 'Finding';
}

/**
 * Resolves the canonical security rule/category identifier for a finding.
 * Strips file location and line suffixes so multiple occurrences of the same rule group together.
 */
export function getFindingRule(finding: any): string {
  const raw = finding.rule || finding.ruleId || finding.criterionId || finding.vulnerabilityClass || finding.title || 'Finding';
  if (typeof raw === 'string' && raw.trim()) {
    return getCleanIssueName({ ...finding, title: raw });
  }
  return getCleanIssueName(finding);
}

/**
 * Resolves normalized severity rank and label.
 */
export function getSeverityRank(finding: any): { rank: number; label: 'HIGH' | 'MEDIUM' | 'LOW' } {
  const sev = String(finding._severityLabel || finding.severity || '').toLowerCase();
  if (sev === 'critical' || sev === 'high') {
    return { rank: 1, label: 'HIGH' };
  }
  if (sev === 'warning' || sev === 'medium') {
    return { rank: 2, label: 'MEDIUM' };
  }
  return { rank: 3, label: 'LOW' };
}

/**
 * Groups findings by canonical rule identifier while strictly preserving
 * every underlying individual finding and their original discovery order.
 */
export function groupFindingsByRule(findings: any[]): FindingGroup[] {
  if (!findings || findings.length === 0) return [];

  const groups: FindingGroup[] = [];
  const groupMap = new Map<string, FindingGroup>();

  for (const finding of findings) {
    const ruleKey = getFindingRule(finding);
    const cat = finding.category || getCategoryFromRule(finding.rule);
    const mapKey = `${cat}:::${ruleKey.toLowerCase()}`;

    let group = groupMap.get(mapKey);
    if (!group) {
      const { rank, label } = getSeverityRank(finding);
      group = {
        id: mapKey,
        rule: ruleKey,
        title: getCleanIssueName(finding),
        category: cat,
        highestSeverityRank: rank,
        highestSeverityLabel: label,
        commonCwe: null,
        allCwes: [],
        totalOccurrences: 0,
        findings: [],
      };
      groupMap.set(mapKey, group);
      groups.push(group);
    }

    group.findings.push(finding);
    const count = (finding.occurrences && finding.occurrences.length > 0)
      ? finding.occurrences.length
      : (finding.count || 1);
    group.totalOccurrences += count;

    const { rank } = getSeverityRank(finding);
    if (rank < group.highestSeverityRank) {
      group.highestSeverityRank = rank;
      group.highestSeverityLabel = rank === 1 ? 'HIGH' : rank === 2 ? 'MEDIUM' : 'LOW';
    }
  }

  // Calculate common CWE across occurrences
  for (const group of groups) {
    const cweSet = new Set<string>();
    let allHaveCwe = true;
    for (const f of group.findings) {
      if (Array.isArray(f.cwes) && f.cwes.length > 0) {
        f.cwes.forEach((c: string) => cweSet.add(c));
      } else if (f.cwe) {
        cweSet.add(f.cwe);
      } else {
        allHaveCwe = false;
      }
    }
    group.allCwes = Array.from(cweSet);
    if (allHaveCwe && cweSet.size === 1) {
      group.commonCwe = Array.from(cweSet)[0];
    } else {
      group.commonCwe = null;
    }
  }

  // Stable sort: Security groups first (HIGH -> MEDIUM -> LOW), followed by quality, bestPractices, performance, style
  const categoryOrder: Record<string, number> = {
    security: 1,
    quality: 2,
    bestPractices: 3,
    performance: 4,
    style: 5,
  };

  groups.sort((a, b) => {
    const catA = categoryOrder[a.category] || 99;
    const catB = categoryOrder[b.category] || 99;
    if (catA !== catB) return catA - catB;
    if (a.highestSeverityRank !== b.highestSeverityRank) {
      return a.highestSeverityRank - b.highestSeverityRank;
    }
    return b.totalOccurrences - a.totalOccurrences;
  });

  return groups;
}

export function getGroupBadge(group: FindingGroup): { label: string; className: string } {
  if (group.category === 'quality') {
    return { label: 'QUALITY', className: 'bg-amber-100 text-amber-800 border-amber-200' };
  }
  if (group.category === 'performance') {
    return { label: 'PERFORMANCE', className: 'bg-purple-100 text-purple-800 border-purple-200' };
  }
  if (group.category === 'bestPractices') {
    return { label: 'BEST PRACTICE', className: 'bg-indigo-100 text-indigo-800 border-indigo-200' };
  }
  if (group.category === 'style') {
    return { label: 'STYLE', className: 'bg-gray-100 text-gray-700 border-gray-200' };
  }
  const sev = group.highestSeverityLabel;
  if (sev === 'HIGH') {
    return { label: 'HIGH', className: 'bg-red-100 text-red-800 border-red-200' };
  }
  if (sev === 'MEDIUM') {
    return { label: 'MEDIUM', className: 'bg-orange-100 text-orange-800 border-orange-200' };
  }
  return { label: 'LOW', className: 'bg-blue-100 text-blue-800 border-blue-200' };
}


type ImpactKey =
  | 'plaintext' | 'predictable' | 'noExpiry' | 'accessControl' | 'cors' | 'infoLeak' | 'enumeration'
  | 'cleartext' | 'clientStorage' | 'jwt' | 'weakHash' | 'sql' | 'xss' | 'traversal' | 'ssrf'
  | 'command' | 'secret' | 'dos' | 'nonceReuse';

const IMPACT_TEXT: Record<ImpactKey, string> = {
  plaintext: 'Passwords or tokens are kept in readable form. Anyone who gets a copy of the database (a leak, a backup, an insider) can read them directly and log in as your users, and on other sites where they reuse the same password.',
  predictable: 'The token or value is generated in a guessable way. An attacker who knows how it is made can work out valid values (for example a password-reset link) and take over accounts without ever receiving the real one.',
  noExpiry: 'Login tokens never expire. A token that is stolen or leaked keeps working forever, so the attacker stays logged in as the user even after the user changes their password.',
  accessControl: "The server does not check that the logged-in user owns the record they ask for. Any user can change the ID in the request and read or change other users' data.",
  cors: 'The server lets any website call it from a visitor\'s browser. A malicious site the user visits could read responses from your API on their behalf, depending on how requests are authenticated.',
  infoLeak: 'Error messages or responses reveal internal details (stack traces, file paths, queries, configuration). Attackers use these details to map the system and plan more precise attacks.',
  enumeration: 'The response tells an attacker whether an account exists. They can test a list of emails to find your real users and then target them with password guessing or phishing.',
  cleartext: 'Data is sent without encryption. Anyone on the same network path (public Wi-Fi, a compromised router) can read or change it in transit, including passwords and session tokens.',
  clientStorage: 'Sensitive tokens are stored where page scripts can read them. If any script on the page is compromised (for example by XSS), it can steal the token and impersonate the user.',
  jwt: 'An attacker could forge or tamper with a JSON Web Token (e.g., modifying header parameters or payload claims such as role: admin or user IDs) and bypass authentication or authorization checks if token signatures and claims are not verified, allowing unauthorized access without possessing a legitimate signing secret.',
  weakHash: 'Using weak, broken, or deprecated hashing algorithms (such as MD5 or SHA-1 for passwords) allows attackers who obtain database hashes to rapidly crack and reverse them into plaintext credentials using collision attacks or precomputed rainbow tables.',
  sql: 'An attacker could inject malicious SQL fragments into input parameters to manipulate database queries. This allows them to bypass authentication, exfiltrate confidential database tables (including passwords and personal data), or modify and delete application records.',
  xss: "Malicious script content could execute in another user's browser session. This could allow an attacker to hijack active sessions by stealing cookies or localStorage tokens, capture sensitive keystrokes, deface the web application, or perform unauthorized actions on behalf of the victim.",
  traversal: 'An attacker could supply directory traversal sequences (such as ../) in file path inputs to read or overwrite sensitive files outside the designated root directory, including server configuration files, environment variables, or application source code.',
  ssrf: 'An attacker could supply a malicious URL to force the server to issue requests to internal network services or cloud metadata endpoints (e.g., 169.254.169.254). This can expose internal microservices, private cluster APIs, and cloud environment credentials not accessible from the public internet.',
  command: 'An attacker could inject and execute arbitrary commands or code on the underlying server or host system, potentially gaining shell access, reading filesystem data, or pivoting into internal infrastructure.',
  secret: 'If this hardcoded secret or API key is committed to version control, anyone with access to the repository can extract the credential. An attacker could use the exposed key to perform unauthorized API calls, access private cloud services, exfiltrate data, or incur substantial unexpected billing charges.',
  nonceReuse: 'The same nonce (IV) is used more than once with the same encryption key. Anyone who gets a copy of the encrypted data (a database leak, a backup, an insider) can compare the encrypted values: knowing or guessing one of them can reveal the others, and with AES-GCM they can also create fake encrypted values that the app accepts as genuine.',
  dos: 'Specially crafted inputs could consume excessive CPU or memory resources, causing server degradation or making the application unavailable to legitimate users.',
};

/** CWE number -> impact text. Checked in the order the finding lists its CWEs. */
const CWE_IMPACT_KEY: Record<string, ImpactKey> = {
  '256': 'plaintext', '257': 'plaintext', '522': 'plaintext',
  '330': 'predictable', '331': 'predictable', '338': 'predictable', '340': 'predictable', '341': 'predictable',
  '613': 'noExpiry', '298': 'noExpiry',
  '639': 'accessControl', '862': 'accessControl', '863': 'accessControl', '284': 'accessControl',
  '285': 'accessControl', '566': 'accessControl', '425': 'accessControl',
  '942': 'cors', '346': 'cors',
  '209': 'infoLeak', '200': 'infoLeak', '215': 'infoLeak', '497': 'infoLeak', '532': 'infoLeak',
  '204': 'enumeration', '203': 'enumeration',
  '319': 'cleartext', '311': 'cleartext',
  '922': 'clientStorage',
  '347': 'jwt', '290': 'jwt',
  '327': 'weakHash', '328': 'weakHash', '916': 'weakHash', '759': 'weakHash', '760': 'weakHash',
  '89': 'sql', '564': 'sql',
  '79': 'xss', '80': 'xss',
  '22': 'traversal', '23': 'traversal', '36': 'traversal', '73': 'traversal',
  '918': 'ssrf',
  '78': 'command', '77': 'command', '94': 'command', '95': 'command',
  '798': 'secret', '259': 'secret', '321': 'secret', '312': 'secret',
  '400': 'dos', '1333': 'dos', '770': 'dos',
  '323': 'nonceReuse', '1204': 'nonceReuse',
};

/** The app's own pattern rules (src/lib/analyzerRules.ts): each rule is one known problem. */
const RULE_IMPACT_KEY: Record<string, ImpactKey> = {
  'SEC-001': 'command', 'SEC-002': 'xss', 'SEC-003': 'secret', 'SEC-004': 'xss', 'SEC-005': 'command',
  'SEC-006': 'xss', 'SEC-007': 'command', 'SEC-008': 'cleartext', 'SEC-009': 'sql', 'SEC-010': 'weakHash',
};

/**
 * Parent CWEs that cover many different problems; a more specific CWE on the same finding wins.
 * Same list as BROAD_CWES in supabase/functions/analyze-repository/services/FindingText.ts.
 */
const BROAD_CWES = new Set(['16', '20', '200', '284', '330', '664', '693', '707', '710']);

/** Keyword fallback for findings without a CWE we have text for. */
function impactKeyFromText(t: string): ImpactKey | undefined {
  if (!t) return undefined;
  const has = (...words: string[]) => words.some(w => t.includes(w));
  // Before 'plaintext': nonce-reuse descriptions often mention plaintexts.
  if (has('nonce reuse', 'reused nonce', 'reuses the same nonce', 'same nonce', 'iv reuse', 'reused iv', 'static iv', 'fixed iv', 'deterministic nonce')) return 'nonceReuse';
  if (has('plaintext', 'plain text', 'cleartext password', 'unhashed')) return 'plaintext';
  if (has('expiration', 'expiry', 'expiresin', 'never expire')) return 'noExpiry';
  if (has('predictable', 'math.random', 'guessable', 'insecure random')) return 'predictable';
  if (has('idor', 'insecure direct object', 'authorization_failure', 'ownership check', 'missing authorization')) return 'accessControl';
  if (has('cors', 'access-control-allow-origin')) return 'cors';
  if (has('stack trace', 'err.stack', 'error.stack', 'information disclosure', 'information leak', 'verbose error')) return 'infoLeak';
  if (has('enumeration')) return 'enumeration';
  if (has('jwt', 'jsonwebtoken')) return 'jwt';
  if (has('md5', 'sha1', 'sha-1', 'weak hash', 'password hashing', 'hashing password')) return 'weakHash';
  if (has('sql') || (t.includes('injection') && t.includes('query'))) return 'sql';
  if (has('xss', 'cross-site scripting', 'innerhtml', 'dangerouslysetinnerhtml')) return 'xss';
  if (has('traversal')) return 'traversal';
  if (has('ssrf', 'server-side request forgery')) return 'ssrf';
  if (has('eval(', 'exec(', 'spawn(', 'command injection')) return 'command';
  if (has('secret_exposure', 'api_key', 'apikey', 'hardcoded secret', 'hardcoded api key', 'sk_live_')) return 'secret';
  if (has('denial of service', 'redos') || /\bdos\b/.test(t)) return 'dos';
  return undefined;
}

/**
 * Returns real-world exploitation scenario or maintainability consequence
 */
export function getRealWorldScenario(finding: any): string {
  // The scanner's own impact, written for this code, always comes first. The stock texts
  // below are only a fallback for findings that have none (older scans, secret detector).
  for (const own of [finding.impact, finding.scenario]) {
    if (typeof own === 'string' && own.trim().length > 10) return own.trim();
  }

  const cat = finding.category || getCategoryFromRule(finding.rule);

  if (cat === 'quality') {
    const rule = finding.rule || '';
    if (rule === 'QUA-008') {
      return 'Deep control flow nesting increases cyclomatic complexity, making future logic modifications error-prone and hiding edge-case bugs during code reviews.';
    }
    if (rule === 'QUA-001') {
      return 'Long functions with multiple responsibilities become difficult to test comprehensively, increasing the risk of unintended side-effects during refactoring.';
    }
    return 'Overly complex or non-modular code impedes comprehension and raises maintenance overhead across engineering teams.';
  }

  if (cat === 'performance') {
    return 'Unoptimized loops, redundant allocations, or synchronous operations can degrade application responsiveness and cause severe latency spikes under production workloads.';
  }

  if (cat === 'bestPractices') {
    return 'Deviations from standard software engineering conventions degrade long-term codebase health and increase debugging time for team members.';
  }

  if (cat === 'style') {
    return 'Inconsistent code formatting and naming patterns reduce developer velocity and make diff inspection during pull requests noisier.';
  }

  // 1. The finding's own CWE ids are the most reliable signal: use the first one we have text for.
  //    Broad parent CWEs (e.g. CWE-330 "insufficient randomness") are used only when no more
  //    specific CWE has text, so ['CWE-330', 'CWE-323'] still gets the nonce-reuse text.
  const ids = (finding.cwes || [])
    .map((raw: unknown) => String(raw).toUpperCase().match(/CWE-(\d+)/)?.[1])
    .filter((id: string | undefined): id is string => !!id && !!CWE_IMPACT_KEY[id]);
  const id = ids.find((x: string) => !BROAD_CWES.has(x)) ?? ids[0];
  if (id) return IMPACT_TEXT[CWE_IMPACT_KEY[id]];

  // The app's own pattern rules name their problem exactly.
  const ruleKey = RULE_IMPACT_KEY[String(finding.rule || '')];
  if (ruleKey) return IMPACT_TEXT[ruleKey];

  // 2. Otherwise the finding's own label (rule, class, and a title the scanner wrote), which names
  //    its kind of problem. The description is not searched: it often names other topics in passing
  //    ("reveals relationships between plaintexts"), which picked the wrong text. The file name in a
  //    "CLASS: file:line" title is left out for the same reason (auth/jwt.ts is not a JWT problem).
  const title = String(finding.title || '').replace(/:\s*\S+:\d+\s*$/, '');
  const label = [title, finding.rule, finding.vulnerabilityClass]
    .filter(Boolean).join(' ').toLowerCase();
  const key = impactKeyFromText(label);
  if (key) return IMPACT_TEXT[key];

  // 3. Nothing written for this finding and no text that matches it: say nothing rather than guess.
  return '';
}

/**
 * The code to show as proof for a finding: the real lines around it, taken from the file by the
 * scanner ("137| code"), or else the code the scanner quoted.
 */
export function getFindingCode(finding: any): string {
  const excerpt = typeof finding?.codeExcerpt === 'string' ? finding.codeExcerpt : '';
  if (excerpt.trim()) return excerpt;
  return finding?.evidence?.[0]?.snippet || finding?.snippet || finding?.code || '';
}

/** Shown when the scanner quoted code that is not in the file: the finding needs a manual look. */
export const QUOTE_NOT_FOUND_NOTE =
  'The code this finding quotes could not be found in the file. Check it against the file before changing anything.';

/**
 * Returns the impact section title based on finding category.
 */
export function getImpactSectionTitle(finding: any): string {
  const cat = finding.category || getCategoryFromRule(finding.rule);
  if (cat === 'quality') return 'Maintainability & Readability Impact';
  if (cat === 'performance') return 'Runtime & Resource Impact';
  if (cat === 'bestPractices') return 'Engineering Recommendation';
  if (cat === 'style') return 'Style Consistency';
  return 'Security Impact';
}

/**
 * Formats the badge label and styling according to category and severity.
 */
export function getCategoryBadge(finding: any): { label: string; className: string } {
  const cat = finding.category || getCategoryFromRule(finding.rule);
  if (cat === 'quality') {
    return { label: 'QUALITY', className: 'bg-amber-100 text-amber-800 border-amber-200' };
  }
  if (cat === 'performance') {
    return { label: 'PERFORMANCE', className: 'bg-purple-100 text-purple-800 border-purple-200' };
  }
  if (cat === 'bestPractices') {
    return { label: 'BEST PRACTICE', className: 'bg-indigo-100 text-indigo-800 border-indigo-200' };
  }
  if (cat === 'style') {
    return { label: 'STYLE', className: 'bg-gray-100 text-gray-700 border-gray-200' };
  }
  // Security finding: use severity rank
  const sev = String(finding._severityLabel || finding.severity || 'HIGH').toUpperCase();
  if (sev === 'CRITICAL' || sev === 'HIGH') {
    return { label: sev === 'CRITICAL' ? 'CRITICAL' : 'HIGH', className: 'bg-red-100 text-red-800 border-red-200' };
  }
  if (sev === 'MEDIUM' || sev === 'WARNING') {
    return { label: 'MEDIUM', className: 'bg-orange-100 text-orange-800 border-orange-200' };
  }
  return { label: 'LOW', className: 'bg-blue-100 text-blue-800 border-blue-200' };
}

/**
 * Formats the issue display title combining the rule/title and file location
 */
export function getFindingDisplayTitle(finding: any): string {
  const rawTitle = finding.title || finding.rule || 'Security Finding';
  const fileName = finding.primaryLocation?.file || finding.file;
  const lineNum = finding.primaryLocation?.line || finding.line;

  if (fileName && rawTitle.includes(fileName)) {
    return rawTitle;
  }

  if (fileName) {
    return `${rawTitle}: ${fileName}${lineNum ? `:${lineNum}` : ''}`;
  }

  return rawTitle;
}

/**
 * Builds a structured, actionable prompt for an AI coding agent tailored by category.
 */
export function getCodingAgentPrompt(finding: any): string {
  const file = finding.primaryLocation?.file || finding.file || 'source file';
  const lineNum = finding.primaryLocation?.line || finding.line;
  const locationText = [
    `File: ${file}`,
    lineNum ? `Line: ${lineNum}` : null
  ].filter(Boolean).join('\n');

  const cat = finding.category || getCategoryFromRule(finding.rule);
  const title = getCleanIssueName(finding);
  const description = finding.description || finding.message || 'Issue detected in source code.';
  const scenario = getRealWorldScenario(finding);
  const snippet = getFindingCode(finding);
  const suggestion = finding.suggestion || finding.remediation || 'Refactor code to resolve this issue.';

  let taskText = 'TASK\nFix the identified security vulnerability.';
  let impactHeader = 'EXPLOIT SCENARIO';
  if (cat === 'quality') {
    taskText = 'TASK\nRefactor code to resolve the identified maintainability and readability issue.';
    impactHeader = 'MAINTAINABILITY IMPACT';
  } else if (cat === 'performance') {
    taskText = 'TASK\nOptimize code to resolve the identified performance bottleneck.';
    impactHeader = 'PERFORMANCE IMPACT';
  } else if (cat === 'bestPractices') {
    taskText = 'TASK\nRefactor code according to software engineering best practices.';
    impactHeader = 'ENGINEERING RECOMMENDATION';
  } else if (cat === 'style') {
    taskText = 'TASK\nFormat code to maintain consistent style and formatting conventions.';
    impactHeader = 'STYLE CONSISTENCY';
  }

  const sections: string[] = [
    taskText,
    `LOCATION\n${locationText}`,
    `ISSUE\n${title}\n\n${description}`,
    finding.quoteNotFound ? `NOTE\n${QUOTE_NOT_FOUND_NOTE}` : '',
    scenario ? `${impactHeader}\n${scenario}` : '',
    snippet ? `CURRENT CODE\n${snippet}` : '',
    `REQUIRED FIX\n${suggestion}`,
    `REQUIREMENTS\n- Preserve existing application behavior.\n- Modify only what is necessary to address the issue.\n- Do not introduce new bugs or regressions.\n- Follow the existing project's coding patterns.\n- Do not modify unrelated files.`,
    `VALIDATION\n- Verify the issue is resolved.\n- Verify the application builds and tests pass.\n- Verify existing functionality is preserved.`
  ].filter(Boolean);

  return sections.join('\n\n');
}

/** A check that ran but did not finish (provider error, rate limit, unreadable answer). */
export interface FailedCheck {
  id: string;
  name: string;
}

/** The checks in a report whose run ended in an error, so their part of the review is missing. */
export function getFailedChecks(report: any): FailedCheck[] {
  const checkpoints = Array.isArray(report?.checkpoints) ? report.checkpoints : [];
  return checkpoints
    .filter((c: any) => c?.status === 'error')
    .map((c: any) => ({ id: String(c.checkpointId ?? ''), name: String(c.checkpointName || c.checkpointId || 'A check') }));
}

/**
 * Verdict for a pasted-code review: FAIL when anything was found; otherwise PASS only if every
 * check finished. With a check missing, "nothing found" is not a pass.
 */
export function getPasteVerdict(securityCount: number, failedChecks: FailedCheck[]): 'PASS' | 'FAIL' | 'NOT_VERIFIED' {
  if (securityCount > 0) return 'FAIL';
  return failedChecks.length > 0 ? 'NOT_VERIFIED' : 'PASS';
}

/** "1 check couldn't run (Session security)." for the report header. */
export function describeFailedChecks(failedChecks: FailedCheck[]): string {
  const n = failedChecks.length;
  if (n === 0) return '';
  const names = failedChecks.map(c => c.name).join(', ');
  return `${n} ${n === 1 ? "check couldn't" : "checks couldn't"} run (${names}), so this report may be missing issues. Scan again to complete it.`;
}
