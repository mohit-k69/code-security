import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Minus,
  ScanLine,
  X,
} from 'lucide-react';
import {
  type ImpactParagraph,
  type ReportIssue,
  type ReportModel,
  type Tier,
  TIER_LABEL,
  PASS_DISCLAIMER,
} from '../../lib/reportSummary';
import { describeFailedChecks, QUOTE_NOT_FOUND_NOTE } from '../../lib/findingsGrouping';
import { checkedPercent, nextBatchSize } from '../../lib/projectScan';

/** Issue cards shown before the "Show N more issues" dropdown. */
const VISIBLE_ISSUES = 2;
/** Code blocks up to this long are shown whole; longer ones show VISIBLE_CODE_LINES first. */
const FOLD_CODE_OVER = 20;
/** Code lines shown before "Show full code": enough to see the problem in context. */
const VISIBLE_CODE_LINES = 15;

/** Font stacks: see .report-sans and .report-mono in src/index.css. */
const SANS = 'report-sans';
const MONO = 'report-mono';

const TIER_STYLE: Record<Tier, string> = {
  now: 'bg-[#FCEBEA] text-[#A1261F]',
  soon: 'bg-[#FBF0DC] text-[#86520A]',
  look: 'bg-[#EEF0F3] text-[#4A5160]',
};

const CARD = 'bg-white border border-[#E7E5E0]';
const PILL_DARK = 'min-h-[44px] px-5 rounded-full bg-[#1C1F24] text-white text-[14.5px] font-semibold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-[#2E333A] transition-colors';
const PILL_LIGHT = 'min-h-[44px] px-[18px] rounded-full border border-[#DAD7D0] bg-white text-[#1C1F24] text-[14.5px] font-medium inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-[#F6F5F2] transition-colors';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function useCopied(): [string | null, (key: string, text: string) => void] {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (key: string, text: string) => {
    copyText(text).then(ok => {
      if (!ok) return;
      setCopied(key);
      setTimeout(() => setCopied(c => (c === key ? null : c)), 2000);
    });
  };
  return [copied, copy];
}

function SectionHeading({ id, children, aside }: { id?: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 flex-wrap">
      <h3 id={id} className="m-0 text-[20px] font-semibold tracking-[-0.01em] text-[#1C1F24]">{children}</h3>
      {aside}
    </div>
  );
}

/** The issue's number, as a small round chip: on its card and where the impact text cites it. */
function IssueNumber({ n, small }: { n: number; small?: boolean }) {
  return (
    <span
      className={`inline-flex items-center justify-center rounded-full bg-[#EEF0F3] text-[#1C1F24] font-bold shrink-0 ${small ? 'w-5 h-5 text-[11.5px] align-[1px] mx-0.5' : 'w-[26px] h-[26px] text-[13px]'}`}
      aria-label={`issue ${n}`}
    >
      {n}
    </span>
  );
}

/** What the "Scan Pending" button can do now. */
export interface ScanPendingAction {
  onScan: () => void;
  /** A scan is running: the button waits. */
  busy?: boolean;
  /** No scans left today: the button is off and says so. */
  limitReached?: boolean;
}

/**
 * A whole project scanned in parts: how many files are checked, and the button that checks the
 * next ones. Without an action (a report opened from Reviews) only the progress shows.
 */
function ProjectProgress({ model, action }: { model: ReportModel; action?: ScanPendingAction }) {
  const progress = model.projectProgress;
  if (!progress || progress.pendingFiles <= 0) return null;
  const percent = checkedPercent(progress);
  const off = Boolean(action?.busy || action?.limitReached);
  const next = nextBatchSize(progress);
  return (
    <div className="flex flex-col gap-3 pt-1" data-testid="scan-pending">
      <div className="flex items-center gap-3">
        <div
          className="flex-1 h-2 rounded-full bg-[#E7E5E0] overflow-hidden"
          role="progressbar"
          aria-label="Files checked"
          aria-valuemin={0}
          aria-valuemax={progress.totalFiles}
          aria-valuenow={progress.checkedFiles}
        >
          <div className="h-full rounded-full bg-[#1C1F24] transition-[width] duration-500" style={{ width: `${percent}%` }} />
        </div>
        <span className={`${MONO} text-[12.5px] text-[#646A73] shrink-0`} data-testid="scan-pending-count">
          {progress.checkedFiles}/{progress.totalFiles} files
        </span>
      </div>
      {action ? (
        <div className="flex items-center gap-x-3 gap-y-2 flex-wrap">
          <button
            type="button"
            onClick={action.onScan}
            disabled={off}
            data-testid="scan-pending-button"
            title={action.limitReached ? 'Daily scan limit reached' : `Check up to ${next} more files`}
            className={`${PILL_DARK} disabled:bg-[#DAD7D0] disabled:text-[#646A73] disabled:cursor-not-allowed`}
          >
            {action.busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <ScanLine className="w-4 h-4" aria-hidden="true" />}
            {action.busy ? 'Scanning…' : action.limitReached ? 'Limit reached' : 'Scan Pending'}
          </button>
          <span className="text-[13px] text-[#646A73]">
            {action.limitReached ? 'You can scan again when your daily scans reset.' : `Checks up to ${next} more files · uses 1 scan`}
          </span>
        </div>
      ) : (
        <p className="m-0 text-[13px] text-[#646A73]">Open this project in Sync Code and press Scan Pending to check the rest.</p>
      )}
    </div>
  );
}

// ─── 1. Verdict ──────────────────────────────────────────────────────────────

function VerdictHeader({
  model,
  onCopyFix,
  fixCopied,
  onDownload,
  downloaded,
  scanPending,
}: {
  model: ReportModel;
  onCopyFix: () => void;
  fixCopied: boolean;
  onDownload?: () => void;
  downloaded?: boolean;
  scanPending?: ScanPendingAction;
}) {
  const tone = model.status === 'fail'
    ? { circle: 'bg-[#FCEBEA]', icon: <X className="w-[22px] h-[22px] text-[#B42318]" strokeWidth={2.4} />, tag: 'bg-[#FCEBEA] text-[#A1261F]' }
    : model.status === 'pass'
      ? { circle: 'bg-[#E4F4EA]', icon: <Check className="w-[22px] h-[22px] text-[#16794A]" strokeWidth={2.4} />, tag: 'bg-[#E4F4EA] text-[#16794A]' }
      : model.status === 'nothing'
        ? { circle: 'bg-[#EEF0F3]', icon: <Minus className="w-[22px] h-[22px] text-[#646A73]" strokeWidth={2.4} />, tag: '' }
        : { circle: 'bg-[#FBF0DC]', icon: <AlertTriangle className="w-[22px] h-[22px] text-[#B26B00]" />, tag: 'bg-[#FBF0DC] text-[#86520A]' };
  // "Nothing to check" is neither safe nor unsafe: no PASS tag next to it.
  const verdictLabel = model.status === 'nothing' ? null : model.verdict === 'NOT_VERIFIED' ? 'NOT VERIFIED' : model.verdict;
  // What was scanned and in which language(s): "Pasted code · JavaScript".
  // Alone (the history view names the scan above), the language reads "Written in JavaScript".
  const langs = model.languages.join(', ');
  const scanned = model.scopeLabel ? [model.scopeLabel, langs].filter(Boolean).join(' · ') : langs ? `Written in ${langs}` : '';
  // When nothing was found, the headline already says the scan didn't finish.
  const failedNote = model.status === 'unverified' && model.issues.length === 0 ? '' : describeFailedChecks(model.failedChecks);

  return (
    <header className={`${CARD} rounded-[20px] p-5 sm:p-7 flex flex-col gap-[18px]`} data-testid="report-verdict">
      <div className="flex gap-4 items-start">
        <div className={`w-12 h-12 rounded-full flex items-center justify-center shrink-0 ${tone.circle}`} aria-hidden="true">{tone.icon}</div>
        <div className="flex-1 min-w-0 flex flex-col gap-1.5">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="m-0 text-[24px] sm:text-[26px] leading-tight font-bold tracking-[-0.01em] text-[#1C1F24]">{model.badge}</h2>
            {verdictLabel && <span className={`${MONO} text-[11.5px] font-semibold tracking-[0.04em] rounded-full px-2.5 py-1 ${tone.tag}`}>{verdictLabel}</span>}
          </div>
          <p className="m-0 text-[16px] leading-normal text-[#3D434C]">{model.headline}</p>
        </div>
      </div>

      {scanned && <p className="m-0 text-[13px] text-[#646A73] truncate" title={scanned} data-testid="report-scanned">{scanned}</p>}
      {model.status === 'pass' && <p className="m-0 text-[13px] text-[#646A73]">{PASS_DISCLAIMER}</p>}

      {model.urgent && model.fix?.humanTasks.length ? (
        <a
          href="#report-manual"
          data-testid="report-urgent"
          className="flex gap-3 items-start no-underline bg-[#FFF6E5] border border-[#F0D9A8] rounded-xl px-4 py-3.5 text-[#5C3D07] hover:bg-[#FFF1D6]"
        >
          <AlertTriangle className="w-[18px] h-[18px] text-[#B26B00] shrink-0 mt-0.5" aria-hidden="true" />
          <span className="text-[14.5px] leading-normal"><strong>Do this first, yourself:</strong> {model.urgent} <span className="underline">See how</span></span>
        </a>
      ) : null}

      {failedNote && (
        <div role="status" data-testid="failed-checks-note" className="flex items-start gap-2.5 rounded-xl bg-[#FFF6E5] border border-[#F0D9A8] px-4 py-3 text-[14px] text-[#5C3D07]">
          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[#B26B00]" aria-hidden="true" />
          <span>{failedNote}</span>
        </div>
      )}
      {model.limits && (
        <div role="status" data-testid="report-limits" className="rounded-xl bg-[#F6F5F2] px-4 py-3 text-[14px] leading-normal text-[#3D434C] flex flex-col gap-1.5">
          <p className="m-0 font-semibold text-[#1C1F24]">What we couldn't check</p>
          <ul className="m-0 pl-5 list-disc flex flex-col gap-1">
            {model.limits.items.map((item, i) => <li key={i}>{item}</li>)}
          </ul>
          {model.limits.next && <p className="m-0"><strong>Next:</strong> {model.limits.next}</p>}
          <ProjectProgress model={model} action={scanPending} />
        </div>
      )}
      {model.caveat && (
        <p className="m-0 text-[14px] leading-normal text-[#3D434C] bg-[#F6F5F2] rounded-xl px-4 py-3" data-testid="report-caveat">{model.caveat}</p>
      )}

      {(model.fix || onDownload) && (
        <div className="flex gap-2.5 flex-wrap">
          {model.fix && (
            <button type="button" onClick={onCopyFix} data-testid="copy-fix-prompt-header" className={`${PILL_DARK} ${fixCopied ? '!bg-[#16794A]' : ''}`}>
              {fixCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {fixCopied ? 'Copied! Paste it into your AI tool' : 'Copy fix prompt'}
            </button>
          )}
          {onDownload && (
            <button
              id="download-results-md-btn"
              type="button"
              onClick={onDownload}
              className={PILL_LIGHT}
              aria-label="Download report (.md)"
            >
              {downloaded ? <Check className="w-4 h-4 text-[#16794A]" /> : <Download className="w-4 h-4" />}
              {downloaded ? 'Downloaded' : 'Download report'}
            </button>
          )}
        </div>
      )}
    </header>
  );
}

// ─── 2. Issues ───────────────────────────────────────────────────────────────

const NUMBERED = /^(\d+)\| ?(.*)$/;

/**
 * The faulty code in a dark box. Real file lines ("12| code") get a line-number gutter with the
 * flagged line marked; long blocks show the lines around it first, with "Show full code".
 */
function CodeProof({ code, line }: { code: string; line: number | null }) {
  const [full, setFull] = useState(false);
  const lines = code.split('\n');
  const numbered = lines.every(l => NUMBERED.test(l));
  if (!numbered) {
    return (
      <pre className={`m-0 rounded-xl bg-[#17191E] py-3 px-4 overflow-x-auto ${MONO} text-[12.5px] leading-[1.75] text-[#E6E8EC] whitespace-pre`}>
        <code>{code}</code>
      </pre>
    );
  }
  const rows = lines.map(l => {
    const [, n, text] = l.match(NUMBERED)!;
    return { n: Number(n), text };
  });
  const long = rows.length > FOLD_CODE_OVER;
  let start = 0;
  let end = rows.length;
  if (!full && long) {
    const hit = Math.max(0, rows.findIndex(r => r.n === line));
    start = Math.min(Math.max(0, hit - 5), rows.length - VISIBLE_CODE_LINES);
    end = start + VISIBLE_CODE_LINES;
  }

  return (
    <div className="flex flex-col gap-2.5">
      <pre className={`m-0 rounded-xl bg-[#17191E] py-3 overflow-x-auto ${MONO} text-[12.5px] leading-[1.75]`}>
        <code className="block min-w-max">
          {rows.slice(start, end).map((r, i) => {
            const hit = line !== null && r.n === line;
            return (
              <span
                key={start + i}
                className={`flex border-l-[3px] ${hit ? 'bg-[rgba(239,68,68,0.16)] border-[#F87171]' : 'border-transparent'}`}
                data-flagged={hit || undefined}
              >
                <span className={`select-none w-12 shrink-0 text-right pr-3.5 ${hit ? 'text-[#FCA5A5]' : 'text-[#8B93A1]'}`}>{r.n}</span>
                <span className="whitespace-pre text-[#E6E8EC] pr-4">{r.text || ' '}</span>
              </span>
            );
          })}
        </code>
      </pre>
      {long && (
        <button type="button" onClick={() => setFull(f => !f)} aria-expanded={full} className={`${PILL_LIGHT} self-start !text-[13.5px] !px-4`}>
          {full ? 'Show less code' : `Show full code (${rows.length} lines)`}
        </button>
      )}
    </div>
  );
}

function IssueCard({ issue, model }: { key?: React.Key; issue: ReportIssue; model: ReportModel }) {
  const where = issue.line ? `Line ${issue.line}` : null;
  const file = issue.file || (model.kind === 'paste' ? 'Pasted code' : null);
  const link = issue.file && model.fileLink ? model.fileLink(issue.file, issue.line) : null;

  return (
    <li className={`${CARD} rounded-2xl px-5 py-5 sm:px-6 flex flex-col gap-3 list-none scroll-mt-4`} data-testid="report-issue" id={`report-issue-${issue.n}`}>
      <div className="flex items-center gap-2.5 flex-wrap">
        <IssueNumber n={issue.n} />
        <span className={`text-[12.5px] font-semibold rounded-full px-[11px] py-1 ${TIER_STYLE[issue.tier]}`}>{TIER_LABEL[issue.tier]}</span>
        <span className={`${MONO} text-[12px] text-[#4A5160] border border-[#E2E4E8] rounded-full px-2.5 py-[3px]`}>{issue.tag}</span>
      </div>
      <h4 className="m-0 text-[18px] leading-snug font-semibold text-[#1C1F24]">{issue.title}</h4>
      {issue.why && <p className="m-0 text-[15px] leading-relaxed text-[#3D434C]">{issue.why}</p>}

      {(file || where) && (
        <div className="flex items-center gap-2 flex-wrap text-[13.5px] text-[#3D434C] min-w-0">
          <FileText className="w-[15px] h-[15px] text-[#646A73] shrink-0" aria-hidden="true" />
          {file && (link ? (
            <a href={link} target="_blank" rel="noopener noreferrer" className={`${MONO} text-[13px] text-[#3B4BC0] hover:text-[#2B378F] break-all inline-flex items-center gap-1`}>
              {file}<ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
            </a>
          ) : (
            <span className={`${MONO} text-[13px] text-[#1C1F24] break-all`}>{file}</span>
          ))}
          {file && where && <span className="text-[#8A8F97]" aria-hidden="true">·</span>}
          {where && <span className="font-semibold">{where}</span>}
        </div>
      )}

      {issue.alsoAt.length > 0 && (
        <p className="m-0 text-[13.5px] leading-normal text-[#3D434C] bg-[#F6F5F2] rounded-[10px] px-3 py-2.5" data-testid="report-also-at">
          Same problem in {issue.alsoAt.length} more {issue.alsoAt.length === 1 ? 'place' : 'places'}:{' '}
          <span className={`${MONO} text-[12.5px] break-all`}>{issue.alsoAt.join(', ')}</span>
        </p>
      )}

      {issue.quoteNotFound && (
        <p className="m-0 text-[13.5px] leading-normal text-[#5C3D07] bg-[#FFF6E5] border border-[#F0D9A8] rounded-[10px] px-3 py-2.5" data-testid="quote-not-found">
          {QUOTE_NOT_FOUND_NOTE}
        </p>
      )}

      {issue.snippet && <CodeProof code={issue.snippet} line={issue.line} />}
    </li>
  );
}

/** "Show 4 more issues (1 Fix now, 2 Fix soon, 1 Worth a look)". */
function moreLabel(hidden: ReportIssue[]): string {
  const counts = (['now', 'soon', 'look'] as Tier[])
    .map(t => [t, hidden.filter(i => i.tier === t).length] as const)
    .filter(([, n]) => n > 0)
    .map(([t, n]) => `${n} ${TIER_LABEL[t]}`);
  return `Show ${hidden.length} more ${hidden.length === 1 ? 'issue' : 'issues'} (${counts.join(', ')})`;
}

function IssuesSection({ model }: { model: ReportModel }) {
  const [showAll, setShowAll] = useState(false);
  const hidden = model.issues.slice(VISIBLE_ISSUES);
  const shown = showAll ? model.issues : model.issues.slice(0, VISIBLE_ISSUES);

  return (
    <section aria-labelledby="report-issues-title" className="flex flex-col gap-3.5">
      <SectionHeading
        id="report-issues-title"
        aside={<span className="text-[13px] font-semibold text-[#3D434C] bg-[#EAE8E3] rounded-full px-2.5 py-0.5">{model.issues.length}</span>}
      >
        Issues found
      </SectionHeading>
      <ol className="flex flex-col gap-3.5 m-0 p-0">
        {shown.map(issue => <IssueCard key={issue.n} issue={issue} model={model} />)}
      </ol>
      {hidden.length > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(s => !s)}
          aria-expanded={showAll}
          data-testid="report-more-issues"
          className="min-h-[52px] rounded-2xl border border-dashed border-[#CFCBC2] bg-white text-[#1C1F24] text-[15px] font-semibold flex items-center justify-center gap-2.5 px-4 py-2 cursor-pointer hover:bg-[#FBFAF8] text-center"
        >
          {showAll ? 'Show fewer issues' : moreLabel(hidden)}
          <ChevronDown className={`w-[18px] h-[18px] shrink-0 transition-transform ${showAll ? 'rotate-180' : ''}`} strokeWidth={2.2} aria-hidden="true" />
        </button>
      )}
    </section>
  );
}

// ─── 3. What this means for you ─────────────────────────────────────────────

function ImpactParagraphView({ p }: { key?: React.Key; p: ImpactParagraph }) {
  return (
    <p className="m-0 text-[15.5px] leading-[1.7] text-[#2E333A]">
      {p.lead && <><strong className="text-[#1C1F24]">{p.lead}.</strong>{' '}</>}
      {p.parts.map((part, i) => ('ref' in part
        ? <a key={i} href={`#report-issue-${part.ref}`} className="no-underline"><IssueNumber n={part.ref} small /></a>
        : <React.Fragment key={i}>{part.text}</React.Fragment>))}
    </p>
  );
}

function ImpactSection({ model }: { model: ReportModel }) {
  const impact = model.impact!;
  const n = model.issues.length;
  return (
    <section aria-labelledby="report-impact-title" className="flex flex-col gap-3.5" data-testid="report-impact">
      <SectionHeading id="report-impact-title">What this means for you</SectionHeading>
      <div className={`${CARD} rounded-2xl p-5 sm:p-6 flex flex-col gap-3.5`}>
        {impact.paragraphs.map((p, i) => <ImpactParagraphView key={i} p={p} />)}
        {impact.more > 0 && (
          <p className="m-0 text-[14px] text-[#646A73]">Plus {impact.more} more {impact.more === 1 ? 'issue' : 'issues'} listed above.</p>
        )}
        {impact.bottomLine && (
          <div className="bg-[#F6F5F2] rounded-xl px-4 py-3.5 text-[15px] leading-normal text-[#1C1F24]">
            <strong>Bottom line:</strong> {impact.bottomLine}
          </div>
        )}
        <p className="m-0 text-[12.5px] text-[#646A73]">
          {impact.source === 'ai'
            ? `Written by Cody's AI from the ${n === 1 ? 'issue' : `${n} issues`} above. It only describes what ${n === 1 ? 'that issue shows' : 'those issues show'}.`
            : 'From what we found in each issue above.'}
        </p>
      </div>
    </section>
  );
}

// ─── 4. Fix prompt ───────────────────────────────────────────────────────────

function FixSection({ model, copied, onCopy }: { model: ReportModel; copied: boolean; onCopy: () => void }) {
  const fix = model.fix!;
  const covers = fix.covered === fix.total
    ? `covers ${fix.total === 1 ? 'the issue' : `all ${fix.total} issues`}`
    : `covers ${fix.covered} of ${fix.total} issues`;
  return (
    <section aria-labelledby="report-fix-title" className="flex flex-col gap-3.5" data-testid="report-fix">
      <SectionHeading id="report-fix-title" aside={<span className="text-[13px] text-[#646A73]">{fix.lineCount} lines · {covers}</span>}>
        Fix prompt
      </SectionHeading>
      <div className={`${CARD} rounded-2xl overflow-hidden`}>
        <div className="flex items-center justify-between gap-3 flex-wrap py-3 pr-3.5 pl-5 border-b border-[#EFEDE8]">
          <p className="m-0 text-[14px] text-[#3D434C]">Paste this into Cursor, Lovable, Claude or v0.</p>
          <button type="button" onClick={onCopy} data-testid="copy-fix-prompt" className={`${PILL_DARK} !text-[14px] !px-[18px] ${copied ? '!bg-[#16794A]' : ''}`}>
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </div>
        <pre className={`m-0 px-5 py-[18px] bg-[#FBFAF8] ${MONO} text-[12.5px] leading-[1.7] text-[#2E333A] whitespace-pre-wrap break-words`}>{fix.prompt}</pre>
      </div>
      <p className="m-0 text-[13.5px] text-[#646A73]">When your AI tool is done, scan again to check the fixes worked.</p>
    </section>
  );
}

// ─── 5. Things only you can do ───────────────────────────────────────────────

function ManualSection({ model }: { model: ReportModel }) {
  const tasks = model.fix!.humanTasks;
  return (
    <section id="report-manual" aria-labelledby="report-manual-title" className="flex flex-col gap-3.5 scroll-mt-4" data-testid="report-human-steps">
      <div className="flex flex-col gap-1">
        <SectionHeading id="report-manual-title">Things only you can do</SectionHeading>
        <p className="m-0 text-[14px] text-[#646A73]">Your AI tool can't do these for you.</p>
      </div>
      <div className="bg-[#FFF9EE] border border-[#F0DFC0] rounded-2xl px-5 py-5 sm:px-6 flex flex-col gap-[18px]">
        {tasks.map((task, i) => {
          const id = `report-manual-task-${i}`;
          return (
            <div key={i} className="flex gap-3.5 items-start">
              <input type="checkbox" id={id} className="w-5 h-5 mt-0.5 shrink-0 accent-[#1C1F24] cursor-pointer" />
              <div className="flex flex-col gap-1.5 min-w-0">
                <label htmlFor={id} className="text-[15.5px] font-semibold text-[#1C1F24] cursor-pointer break-words">{task.title}</label>
                {task.why && <p className="m-0 text-[14px] leading-normal text-[#6A4A12]">{task.why}</p>}
                <ol className="mt-1 mb-0 pl-5 flex flex-col gap-1 text-[14.5px] leading-normal text-[#2E333A] list-decimal">
                  {task.steps.map((step, j) => <li key={j}>{step}</li>)}
                </ol>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ─── The report ──────────────────────────────────────────────────────────────

export interface ScanReportProps {
  model: ReportModel;
  onDownload?: () => void;
  downloaded?: boolean;
  /** Whole-project scans with files still pending: what "Scan Pending" does here. */
  scanPending?: ScanPendingAction;
}

/**
 * The scan results: verdict, numbered issues with the faulty code, "What this means for you",
 * one fix prompt, then the steps only the user can take.
 * Used by the live results panel and by a review opened from history.
 */
export function ScanReport({ model, onDownload, downloaded, scanPending }: ScanReportProps) {
  const [copied, copy] = useCopied();
  const footer = [
    model.status === 'pass' || model.status === 'nothing' ? '' : 'No scan can promise code is 100% safe.',
    model.otherNotes.length > 0 && onDownload ? "Code tidiness notes, which aren't security problems, are in the downloaded report." : '',
  ].filter(Boolean).join(' ');

  return (
    <div className={`flex flex-col gap-7 sm:gap-8 text-left text-[#1C1F24] ${SANS}`} data-testid="scan-report">
      <VerdictHeader
        model={model}
        onCopyFix={() => copy('fix-header', model.fix!.prompt)}
        fixCopied={copied === 'fix-header'}
        onDownload={onDownload}
        downloaded={downloaded}
        scanPending={scanPending}
      />
      {model.issues.length > 0 && <IssuesSection model={model} />}
      {model.impact && model.status !== 'pass' && <ImpactSection model={model} />}
      {model.fix && <FixSection model={model} copied={copied === 'fix'} onCopy={() => copy('fix', model.fix!.prompt)} />}
      {model.fix && model.fix.humanTasks.length > 0 && <ManualSection model={model} />}
      {footer && <p className="m-0 text-[12.5px] text-[#646A73] text-center">{footer}</p>}
    </div>
  );
}
