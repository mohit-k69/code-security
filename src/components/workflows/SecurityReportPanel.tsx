import React, { useState } from 'react';
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react';
import { ScanReport } from '../report/ScanReport';
import {
  buildReportMarkdown,
  buildReportModel,
  getScanKind,
  getScopeLabel,
  makeGithubFileLink,
  type ScanKind,
} from '../../lib/reportSummary';
import {
  type FindingGroup,
  getCategoryFromRule,
  getCleanIssueName,
  getFindingRule,
  getSeverityRank,
  groupFindingsByRule,
  getGroupBadge,
  getRealWorldScenario,
  getImpactSectionTitle,
  getCategoryBadge,
  getFindingDisplayTitle,
  getReportVerdict,
} from '../../lib/findingsGrouping';

export {
  type FindingGroup,
  getCategoryFromRule,
  getCleanIssueName,
  getFindingRule,
  getSeverityRank,
  groupFindingsByRule,
  getGroupBadge,
  getRealWorldScenario,
  getImpactSectionTitle,
  getCategoryBadge,
  getFindingDisplayTitle,
};

interface SecurityReportPanelProps {
  report: any;
  isAnalyzing: boolean;
  workflow?: string;
  analysisError?: string | null;
  /**
   * The open repository's "Scan Pending": checks the next files of this whole-project
   * report. Absent where no repository screen can run it.
   */
  onScanPending?: (report: any) => void;
  isLimitReached?: boolean;
}


/**
 * Downloads generated Markdown document to user device.
 */
export function downloadMarkdownDocument(fileName: string, content: string): boolean {
  try {
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return true;
  } catch (err) {
    console.error('Failed to download markdown document:', err);
    return false;
  }
}

/**
 * The downloadable report: the same verdict, issues, story and fix prompt as the screen.
 * `findings` are the normalized findings (with _severityLabel and category).
 */
export function generateRemediationMarkdown(report: any, findings: any[], kind?: ScanKind): string {
  const scanKind = kind ?? getScanKind(report);
  const securityCount = findings.filter(f => (f.category || getCategoryFromRule(f.rule)) === 'security').length;
  const verdict = report?.verdict || (securityCount === 0 ? 'PASS' : 'FAIL');
  const model = buildReportModel(report, findings, verdict, {
    kind: scanKind,
    scopeLabel: getScopeLabel(report, scanKind),
  });
  const owner = report?.repository?.owner;
  const name = report?.repository?.name || (typeof report?.repository === 'string' ? report.repository : null) || report?.target || 'Code Review';
  const targetName = owner && name && name !== 'paste_snippet' ? `${owner}/${name}` : name === 'paste_snippet' ? 'Pasted code' : name;
  return buildReportMarkdown(model, targetName, report?.generatedAt || report?.timestamp);
}

/** Only real finding objects: saved or AI-made reports can hold nulls or stray values. */
const findingList = (value: unknown): any[] =>
  Array.isArray(value) ? value.filter((f) => f !== null && typeof f === 'object') : [];

/**
 * Memoized: App re-renders on every key typed in Paste Code, while the report's
 * props stay the same, so the report is not rebuilt for each keystroke.
 */
export const SecurityReportPanel = React.memo(SecurityReportPanelView);

function SecurityReportPanelView({ 
  report, 
  isAnalyzing,
  workflow,
  analysisError,
  onScanPending,
  isLimitReached = false,
}: SecurityReportPanelProps) {
  const [isDownloaded, setIsDownloaded] = useState(false);

  if (isAnalyzing) {
    return (
      <div className="w-full bg-white border-l border-gray-200 flex flex-col items-center justify-center h-full p-8 text-center shrink-0">
        <Loader2 className="w-10 h-10 text-blue-500 animate-spin mb-4" />
        <h3 className="text-gray-900 font-medium text-lg">Running Security Review...</h3>
        <p className="text-gray-500 text-sm mt-2">Checking your code for security problems.</p>
      </div>
    );
  }

  if (analysisError || report?.error) {
    return (
      <div className="w-full bg-white border-l border-gray-200 flex flex-col items-center justify-center h-full p-8 text-center shrink-0">
        <div className="w-12 h-12 rounded-full bg-red-100 flex items-center justify-center mb-3">
          <AlertTriangle className="w-6 h-6 text-red-600" />
        </div>
        <h3 className="text-gray-900 font-medium text-lg">Analysis Error</h3>
        <p className="text-red-600 text-sm mt-2 max-w-xs text-center">
          {analysisError || report?.error || 'Security analysis encountered an error. Please try again.'}
        </p>
      </div>
    );
  }

  if (!report) {
    return (
      <div className="w-full bg-white border-l border-gray-200 flex flex-col items-center justify-center h-full p-8 text-center shrink-0">
        <div className="mb-32 flex flex-col items-center">
          <div className="w-16 h-16 bg-gray-50 rounded-full flex items-center justify-center mb-4 border border-gray-100">
            <ShieldCheck className="w-8 h-8 text-gray-300" />
          </div>
          <h3 className="text-gray-900 font-medium text-lg">No Analysis Results</h3>
          <p className="text-gray-500 text-sm mt-2">Your security analysis will appear here.</p>
        </div>
      </div>
    );
  }

  const getSeverityRank = (finding: any): { rank: number; label: 'HIGH' | 'MEDIUM' | 'LOW' } => {
    const sev = String(finding.severity || '').toLowerCase();
    if (sev === 'critical' || sev === 'high') {
      return { rank: 1, label: 'HIGH' };
    }
    if (sev === 'warning' || sev === 'medium') {
      return { rank: 2, label: 'MEDIUM' };
    }
    return { rank: 3, label: 'LOW' };
  };

  let allFindings: any[] = [];
  if (Array.isArray(report.findings)) {
    allFindings = findingList(report.findings).map((f: any) => {
      const { rank, label } = getSeverityRank(f);
      const cat = f.category || getCategoryFromRule(f.rule);
      return { ...f, category: cat, _severityRank: rank, _severityLabel: label };
    });
  } else if (report.findings) {
    const criticalList = findingList(report.findings?.critical).map((f: any) => ({ ...f, category: f.category || getCategoryFromRule(f.rule), _severityRank: 1, _severityLabel: 'HIGH' as const }));
    const warningList = findingList(report.findings?.warning).map((f: any) => ({ ...f, category: f.category || getCategoryFromRule(f.rule), _severityRank: 2, _severityLabel: 'MEDIUM' as const }));
    const infoList = findingList(report.findings?.info).map((f: any) => ({ ...f, category: f.category || getCategoryFromRule(f.rule), _severityRank: 3, _severityLabel: 'LOW' as const }));
    allFindings = [...criticalList, ...warningList, ...infoList];
  }

  // Stable sort: Security findings first (HIGH -> MEDIUM -> LOW), followed by quality, bestPractices, performance, style
  const categoryOrder: Record<string, number> = {
    security: 1,
    quality: 2,
    bestPractices: 3,
    performance: 4,
    style: 5,
  };

  allFindings.sort((a, b) => {
    const catA = categoryOrder[a.category] || 99;
    const catB = categoryOrder[b.category] || 99;
    if (catA !== catB) return catA - catB;
    return a._severityRank - b._severityRank;
  });

  const securityFindings = allFindings.filter(f => f.category === 'security');
  const securityCount = securityFindings.length;

  // The scanner's verdict, decided by one rule for every kind of scan.
  const effectiveVerdict = getReportVerdict(report, securityCount);

  // Pasted code, uploads, PRs and whole projects each get their own wording.
  const scanKind = getScanKind(report, workflow);
  const model = buildReportModel(report, allFindings, effectiveVerdict, {
    kind: scanKind,
    scopeLabel: getScopeLabel(report, scanKind),
    fileLink: workflow === 'github' || report?.reviewType === 'github'
      ? makeGithubFileLink(report?.repository?.owner, report?.repository?.name, report?.repository?.commitSha)
      : undefined,
  });

  const handleDownloadMarkdown = () => {
    try {
      const reportForDownload = {
        ...report,
        verdict: effectiveVerdict
      };
      const mdContent = generateRemediationMarkdown(reportForDownload, allFindings, scanKind);
      const repoName = report.repository?.name || (typeof report.repository === 'string' ? report.repository : null);
      const rawName = typeof repoName === 'string' && repoName ? repoName : 'code';
      const cleanName = rawName.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase() || 'code';
      const fileName = `${cleanName}-security-report.md`;

      const success = downloadMarkdownDocument(fileName, mdContent);
      if (success) {
        setIsDownloaded(true);
        setTimeout(() => {
          setIsDownloaded(false);
        }, 2500);
      }
    } catch (err) {
      console.error('Failed to download markdown file:', err);
    }
  };

  return (
    <div className="w-full bg-[#F6F5F2] border-l border-gray-200 flex flex-col h-full shrink-0">
      <div className="p-4 sm:p-6 lg:p-8 flex-1 overflow-y-auto custom-scrollbar">
        <ScanReport
          model={model}
          onDownload={allFindings.length > 0 ? handleDownloadMarkdown : undefined}
          downloaded={isDownloaded}
          scanPending={onScanPending && model.projectProgress?.pendingFiles
            ? { onScan: () => onScanPending(report), limitReached: isLimitReached }
            : undefined}
        />
      </div>
    </div>
  );
}
