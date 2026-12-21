import React, { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  UserRound,
} from 'lucide-react';
import {
  type ReportIssue,
  type ReportModel,
  type Tier,
  TIER_LABEL,
  PASS_DISCLAIMER,
  buildSingleFixPrompt,
} from '../../lib/reportSummary';
import { getCleanIssueName, describeFailedChecks, QUOTE_NOT_FOUND_NOTE } from '../../lib/findingsGrouping';

/** Issues shown before "Show more": enough for a typical scan, short enough to scan in seconds. */
const VISIBLE_ISSUES = 5;

const TIER_STYLE: Record<Tier, { dot: string; pill: string }> = {
  now: { dot: 'bg-red-500', pill: 'bg-red-50 text-red-700 border-red-200' },
  soon: { dot: 'bg-amber-500', pill: 'bg-amber-50 text-amber-800 border-amber-200' },
  look: { dot: 'bg-gray-400', pill: 'bg-gray-50 text-gray-700 border-gray-200' },
};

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

function SectionTitle({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <h3 id={id} className="text-[11px] font-bold text-gray-500 uppercase tracking-wider mb-2.5">
      {children}
    </h3>
  );
}

function TierPill({ tier }: { tier: Tier }) {
  const s = TIER_STYLE[tier];
  return (
    <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2 py-0.5 rounded-full border shrink-0 ${s.pill}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${s.dot}`} aria-hidden="true" />
      {TIER_LABEL[tier]}
    </span>
  );
}

// ─── Block 1: verdict ────────────────────────────────────────────────────────

function VerdictHeader({
  model,
  onCopyFix,
  fixCopied,
  onDownload,
  downloaded,
}: {
  model: ReportModel;
  onCopyFix: () => void;
  fixCopied: boolean;
  onDownload?: () => void;
  downloaded?: boolean;
}) {
  const tone = model.status === 'fail'
    ? { icon: <AlertTriangle className="w-5 h-5 text-red-600" />, circle: 'bg-red-100', text: 'text-red-700', tag: 'border-red-200 text-red-700' }
    : model.status === 'pass'
      ? { icon: <Check className="w-5 h-5 text-emerald-600" />, circle: 'bg-emerald-100', text: 'text-emerald-700', tag: 'border-emerald-200 text-emerald-700' }
      : { icon: <AlertTriangle className="w-5 h-5 text-amber-600" />, circle: 'bg-amber-100', text: 'text-amber-800', tag: 'border-amber-200 text-amber-800' };
  const verdictLabel = model.verdict === 'NOT_VERIFIED' ? 'NOT VERIFIED' : model.verdict;
  // When nothing was found, the headline already says the scan didn't finish.
  const failedNote = model.status === 'unverified' && model.issues.length === 0 ? '' : describeFailedChecks(model.failedChecks);
  const parts = model.fix?.parts.length ?? 0;

  return (
    <header className="space-y-3" data-testid="report-verdict">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${tone.circle}`}>{tone.icon}</div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className={`text-xl font-bold leading-tight ${tone.text}`}>{model.badge}</h2>
              <span className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded border bg-white ${tone.tag}`}>
                {verdictLabel}
              </span>
            </div>
            <p className="mt-1 text-[15px] font-semibold text-gray-900 leading-snug">{model.headline}</p>
          </div>
        </div>
        {onDownload && (
          <button
            id="download-results-md-btn"
            type="button"
            onClick={onDownload}
            className={`p-2 rounded-lg transition-all border cursor-pointer flex items-center justify-center shrink-0 ${
              downloaded
                ? 'bg-emerald-50 text-emerald-600 border-emerald-300'
                : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50 hover:text-gray-900 hover:border-gray-300'
            }`}
            title={downloaded ? 'Downloaded' : 'Download report (.md)'}
            aria-label="Download report (.md)"
          >
            {downloaded ? <Check className="w-4 h-4 text-emerald-600" /> : <Download className="w-4 h-4" />}
          </button>
        )}
      </div>

      {model.scopeLabel && <p className="text-xs text-gray-500 truncate" title={model.scopeLabel}>{model.scopeLabel}</p>}
      {model.status === 'pass' && <p className="text-xs text-gray-500">{PASS_DISCLAIMER}</p>}

      {failedNote && (
        <div role="status" data-testid="failed-checks-note" className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
          <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-amber-600" />
          <span>{failedNote}</span>
        </div>
      )}
      {model.caveat && (
        <p className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-2.5">{model.caveat}</p>
      )}

      {model.fix && (
        <button
          type="button"
          onClick={onCopyFix}
          data-testid="copy-fix-prompt-header"
          className={`w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold transition-colors cursor-pointer ${
            fixCopied ? 'bg-emerald-600 text-white' : 'bg-gray-900 text-white hover:bg-gray-800'
          }`}
        >
          {fixCopied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          {fixCopied ? 'Copied — paste it into your AI tool' : parts > 1 ? `Copy fix prompt (part 1 of ${parts})` : 'Copy fix prompt'}
        </button>
      )}
    </header>
  );
}

// ─── Block 2: issues ─────────────────────────────────────────────────────────

const NUMBERED = /^(\d+)\| ?(.*)$/;

/** The issue's code. Real file lines ("12| code") get a line-number gutter, with the flagged line marked. */
function CodeProof({ code, line }: { code: string; line: number | null }) {
  const lines = code.split('\n');
  const numbered = lines.every(l => NUMBERED.test(l));
  return (
    <pre className="mt-2.5 rounded-lg bg-gray-900 border border-gray-800 py-2.5 overflow-x-auto text-xs leading-relaxed">
      {numbered ? (
        <code className="font-mono text-gray-100 block min-w-max">
          {lines.map((l, i) => {
            const [, n, text] = l.match(NUMBERED)!;
            const hit = line !== null && Number(n) === line;
            return (
              <span key={i} className={`flex pr-3 ${hit ? 'bg-red-500/15' : ''}`} data-flagged={hit || undefined}>
                <span className={`select-none w-12 shrink-0 text-right pr-3 border-l-2 ${hit ? 'border-red-400 text-red-200' : 'border-transparent text-gray-500'}`}>{n}</span>
                <span className="whitespace-pre">{text || ' '}</span>
              </span>
            );
          })}
        </code>
      ) : (
        <code className="font-mono text-gray-100 whitespace-pre block px-3">{code}</code>
      )}
    </pre>
  );
}

function IssueCard({ issue, model, copied, onCopy }: {
  key?: React.Key;
  issue: ReportIssue;
  model: ReportModel;
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const f = issue.finding;
  const loc = issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}` : model.kind === 'paste' && issue.line ? `Line ${issue.line} of your pasted code` : null;
  const link = issue.file && model.fileLink ? model.fileLink(issue.file, issue.line) : null;
  const cwes: string[] = Array.isArray(f.cwes) ? f.cwes : [];
  const occurrences: any[] = Array.isArray(f.occurrences) && f.occurrences.length > 1 ? f.occurrences : [];
  const suggestion = f.suggestion || f.remediation;
  const copyKey = `issue-${issue.n}`;

  return (
    <li className="rounded-xl border border-gray-200 bg-white p-4" data-testid="report-issue">
      <div className="flex gap-3">
        <span className="w-6 h-6 rounded-full bg-gray-100 text-gray-700 text-xs font-bold font-mono flex items-center justify-center shrink-0" aria-label={`Issue ${issue.n}`}>
          {issue.n}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <TierPill tier={issue.tier} />
            <h4 className="text-sm font-semibold text-gray-900 leading-snug">{issue.title}</h4>
          </div>
          {loc && (
            link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs font-mono text-gray-600 hover:text-gray-900 underline underline-offset-2 break-all">
                {loc}
                <ExternalLink className="w-3 h-3 shrink-0" />
              </a>
            ) : (
              <p className="mt-1 text-xs font-mono text-gray-600 break-all">{loc}</p>
            )
          )}
          {issue.why && <p className="mt-1.5 text-sm text-gray-700 leading-relaxed">{issue.why}</p>}
          {issue.quoteNotFound && (
            <p className="mt-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5" data-testid="quote-not-found">
              {QUOTE_NOT_FOUND_NOTE}
            </p>
          )}
          {issue.snippet && <CodeProof code={issue.snippet} line={issue.line} />}

          <button
            type="button"
            onClick={() => setOpen(o => !o)}
            aria-expanded={open}
            className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-900 cursor-pointer"
          >
            {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            Technical details
          </button>

          {open && (
            <div className="mt-2 space-y-2.5 text-xs text-gray-700 border-t border-gray-100 pt-2.5">
              <p>
                <span className="font-mono text-gray-900">{issue.technicalName}</span>
                {cwes.length > 0 && <span className="text-gray-500"> · {cwes.join(', ')}</span>}
              </p>
              {f.description && f.description.trim() !== issue.why && <p className="leading-relaxed">{f.description}</p>}
              {issue.impact && <p className="leading-relaxed text-gray-600">{issue.impact}</p>}
              {suggestion && (
                <p className="leading-relaxed"><span className="font-semibold text-gray-900">Suggested fix: </span>{suggestion}</p>
              )}
              {occurrences.length > 0 && (
                <div>
                  <p className="font-semibold text-gray-900 mb-1">Also found at</p>
                  <ul className="font-mono text-[11px] space-y-0.5 max-h-32 overflow-y-auto custom-scrollbar">
                    {occurrences.map((o, i) => <li key={i} className="truncate">{o.file ? `${o.file}:${o.line}` : `line ${o.line}`}</li>)}
                  </ul>
                </div>
              )}
              <button
                type="button"
                onClick={() => onCopy(copyKey, buildSingleFixPrompt(issue, model.kind))}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md font-medium border cursor-pointer transition-colors ${
                  copied === copyKey ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
                }`}
              >
                {copied === copyKey ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copied === copyKey ? 'Copied' : 'Copy just this fix'}
              </button>
            </div>
          )}
        </div>
      </div>
    </li>
  );
}

// ─── Block 3: story ──────────────────────────────────────────────────────────

function StorySection({ model }: { model: ReportModel }) {
  const story = model.story!;
  return (
    <section aria-labelledby="report-story-title" data-testid="report-story">
      <SectionTitle id="report-story-title">{model.kind === 'pr' ? 'What could happen if you merge this' : 'What could happen if you ship this'}</SectionTitle>
      <div className="rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm text-gray-800 leading-relaxed space-y-2">
        {story.mode === 'separate' ? (
          <>
            <p>{story.intro}</p>
            <ul className="list-disc pl-5 space-y-1">
              {story.lines.map((l, i) => <li key={i}>{l}</li>)}
            </ul>
          </>
        ) : (
          <p>{story.lines.join(' ')}</p>
        )}
        {story.more > 0 && (
          <p className="text-gray-500 text-xs">Plus {story.more} more {story.more === 1 ? 'issue' : 'issues'} listed above.</p>
        )}
        {story.bottomLine && <p className="font-semibold text-gray-900">{story.bottomLine}</p>}
      </div>
    </section>
  );
}

// ─── Block 4: fix prompt ─────────────────────────────────────────────────────

function FixSection({ model, part, setPart, copied, onCopy }: {
  model: ReportModel;
  part: number;
  setPart: (n: number) => void;
  copied: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  const fix = model.fix!;
  const n = fix.parts.length;
  const key = `fix-${part}`;
  return (
    <section aria-labelledby="report-fix-title" data-testid="report-fix">
      <SectionTitle id="report-fix-title">Fix prompt</SectionTitle>
      <p className="text-xs text-gray-600 mb-2.5">
        Paste this into Cursor, Lovable, Claude, v0 or your AI coding tool.
        {n > 1 && ' There are a lot of fixes, so they are split into parts. Do one part, scan again, then the next.'}
      </p>
      {n > 1 && (
        <div className="inline-flex p-0.5 mb-2.5 rounded-lg bg-gray-100 border border-gray-200" role="tablist">
          {fix.parts.map((_, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={part === i}
              onClick={() => setPart(i)}
              className={`px-3 py-1 text-xs font-semibold rounded-md cursor-pointer transition-colors ${
                part === i ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              Part {i + 1}
            </button>
          ))}
        </div>
      )}
      <div className="relative rounded-xl border border-gray-200 bg-white">
        <button
          type="button"
          onClick={() => onCopy(key, fix.parts[part])}
          data-testid="copy-fix-prompt"
          className={`absolute top-2 right-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer transition-colors ${
            copied === key ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-white text-gray-700 border-gray-200 hover:bg-gray-50'
          }`}
        >
          {copied === key ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
          {copied === key ? 'Copied' : 'Copy'}
        </button>
        <pre className="p-4 pt-10 max-h-96 overflow-auto custom-scrollbar text-xs font-mono text-gray-800 leading-relaxed whitespace-pre-wrap break-words">
          {fix.parts[part]}
        </pre>
      </div>
      <p className="mt-2 text-xs text-gray-500">When your AI tool is done, scan again to confirm the fixes worked.</p>

      {fix.humanTasks.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4" data-testid="report-human-steps">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-amber-900">
            <UserRound className="w-4 h-4" />
            Do this yourself (your AI tool can't)
          </p>
          <div className="mt-3 space-y-3">
            {fix.humanTasks.map((task, i) => (
              <div key={i} className={i > 0 ? 'pt-3 border-t border-amber-200/70' : ''}>
                <p className="text-sm font-semibold text-gray-900 break-words">{task.title}</p>
                {task.why && <p className="mt-0.5 text-xs text-amber-900/80">{task.why}</p>}
                <ul className="mt-2 list-disc pl-5 space-y-1 text-sm text-gray-800 leading-relaxed marker:text-amber-600">
                  {task.steps.map((step, j) => <li key={j}>{step}</li>)}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// ─── Footer: other notes ─────────────────────────────────────────────────────

function OtherNotes({ notes }: { notes: any[] }) {
  const [open, setOpen] = useState(false);
  return (
    <section data-testid="report-other-notes">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
      >
        <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wider">Other notes ({notes.length})</span>
        {open ? <ChevronDown className="w-4 h-4 text-gray-500" /> : <ChevronRight className="w-4 h-4 text-gray-500" />}
      </button>
      <p className="text-xs text-gray-500 mt-1">Code quality notes. Not security problems, and they don't affect the verdict.</p>
      {open && (
        <ul className="mt-2.5 space-y-2">
          {notes.map((note, i) => {
            const file = note.primaryLocation?.file || note.file;
            const line = note.primaryLocation?.line || note.line;
            return (
              <li key={i} className="rounded-lg border border-gray-200 p-3 text-xs">
                <p className="font-semibold text-gray-900">{getCleanIssueName(note)}</p>
                {file && <p className="font-mono text-gray-500 mt-0.5 break-all">{file}{line ? `:${line}` : ''}</p>}
                {(note.description || note.message) && <p className="text-gray-700 mt-1 leading-relaxed">{note.description || note.message}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ─── The report ──────────────────────────────────────────────────────────────

export interface ScanReportProps {
  model: ReportModel;
  onDownload?: () => void;
  downloaded?: boolean;
}

/**
 * The scan results: verdict, numbered issues with proof, one "what could happen", one fix prompt.
 * Used by the live results panel and by a review opened from history.
 */
export function ScanReport({ model, onDownload, downloaded }: ScanReportProps) {
  const [copied, copy] = useCopied();
  const [part, setPart] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? model.issues : model.issues.slice(0, VISIBLE_ISSUES);
  const hidden = model.issues.length - visible.length;

  return (
    <div className="space-y-6 text-left" data-testid="scan-report">
      <VerdictHeader
        model={model}
        onCopyFix={() => { setPart(0); copy('fix-header', model.fix!.parts[0]); }}
        fixCopied={copied === 'fix-header'}
        onDownload={onDownload}
        downloaded={downloaded}
      />

      {model.issues.length > 0 && (
        <section aria-labelledby="report-issues-title">
          <SectionTitle id="report-issues-title">Issues found</SectionTitle>
          <ol className="space-y-3">
            {visible.map(issue => (
              <IssueCard key={issue.n} issue={issue} model={model} copied={copied} onCopy={copy} />
            ))}
          </ol>
          {hidden > 0 && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="mt-3 w-full py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 cursor-pointer"
            >
              Show {hidden} more {hidden === 1 ? 'issue' : 'issues'}
            </button>
          )}
        </section>
      )}

      {model.story && <StorySection model={model} />}
      {model.fix && <FixSection model={model} part={part} setPart={setPart} copied={copied} onCopy={copy} />}
      {model.otherNotes.length > 0 && <OtherNotes notes={model.otherNotes} />}
    </div>
  );
}
