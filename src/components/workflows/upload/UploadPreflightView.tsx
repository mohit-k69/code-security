import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { AlertCircle, ArrowRight, FileArchive, FileCode, ImageIcon, Loader2 } from 'lucide-react';
import { PreflightResult } from '../../../lib/upload/types';
import { leftOutNote, uploadOutcome } from '../../../lib/upload/uploadOutcome';

export interface OcrState {
  isRunning: boolean;
  isComplete: boolean;
  error?: string;
  /** What to try next, shown under the error. */
  hint?: string;
  /** The picture holds no code (a photo, or writing only): nothing to scan. */
  noCode?: boolean;
  /** The start of the code read from the picture, to show on request. */
  extractedSnippet?: string;
}

interface UploadPreflightViewProps {
  isProcessing: boolean;
  preflightResult: PreflightResult | null;
  onReset: () => void;
  onStartReview?: (result: PreflightResult) => void;
  isAnalyzing?: boolean;
  isLimitReached?: boolean;
  ocrState?: OcrState;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The upload's outcome, and nothing about how it was checked: Cody can review it (file name and
 * Start Security Review), or it can't (a plain reason and what to do next).
 */
export const UploadPreflightView: React.FC<UploadPreflightViewProps> = ({
  isProcessing,
  preflightResult,
  onReset,
  onStartReview,
  isAnalyzing = false,
  isLimitReached = false,
  ocrState,
}) => {
  const [showCode, setShowCode] = useState(false);
  const outcome = uploadOutcome(isProcessing, preflightResult, ocrState);

  const secondaryButton = (label: string) => (
    <button
      onClick={onReset}
      className="w-full py-2.5 text-[14px] font-medium text-gray-500 hover:text-gray-900 transition-colors cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f2a24]/20"
    >
      {label}
    </button>
  );

  return (
    <motion.div
      key={outcome.kind}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.2 }}
      className="w-full max-w-md mx-auto bg-white rounded-3xl border border-gray-200/70 shadow-sm px-6 py-8 sm:px-8 sm:py-10 flex flex-col items-center text-center"
      role="status"
      aria-live="polite"
    >
      {outcome.kind === 'checking' && (
        <>
          <div className="w-14 h-14 rounded-full bg-[#f5eeea] flex items-center justify-center mb-5">
            <Loader2 className="w-6 h-6 text-[#3f2a24] animate-spin" />
          </div>
          <h3 className="text-[17px] font-semibold text-gray-900 tracking-tight">{outcome.title}</h3>
          <p className="mt-1.5 text-[14px] text-gray-500">This only takes a moment.</p>
        </>
      )}

      {outcome.kind === 'refused' && (
        <>
          <div className="w-14 h-14 rounded-full bg-rose-50 flex items-center justify-center mb-5">
            <AlertCircle className="w-7 h-7 text-rose-500" />
          </div>
          <h3 className="text-[19px] font-semibold text-gray-900 tracking-tight">{outcome.refusal.title}</h3>
          <p className="mt-2 text-[15px] leading-relaxed text-gray-600 max-w-sm">{outcome.refusal.message}</p>
          {outcome.refusal.hint && (
            <p className="mt-2 text-[13px] leading-relaxed text-gray-400 max-w-sm">{outcome.refusal.hint}</p>
          )}
          {preflightResult && preflightResult.primaryFileName !== 'none' && (
            <p className="mt-5 text-[12px] text-gray-400 truncate max-w-full">{preflightResult.primaryFileName}</p>
          )}
          <button
            onClick={onReset}
            className="mt-6 w-full py-3 px-6 rounded-full bg-[#3f2a24] text-white text-[15px] font-semibold hover:bg-[#2c1d19] transition-colors cursor-pointer shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f2a24]/30"
          >
            Choose Another File
          </button>
        </>
      )}

      {outcome.kind === 'ready' && preflightResult && (
        <>
          <div className="w-14 h-14 rounded-2xl bg-[#f5eeea] flex items-center justify-center mb-5">
            {preflightResult.uploadType === 'zip' ? (
              <FileArchive className="w-6 h-6 text-[#3f2a24]" />
            ) : preflightResult.uploadType === 'image' ? (
              <ImageIcon className="w-6 h-6 text-[#3f2a24]" />
            ) : (
              <FileCode className="w-6 h-6 text-[#3f2a24]" />
            )}
          </div>
          <h3 className="text-[17px] font-semibold text-gray-900 tracking-tight truncate max-w-full">
            {preflightResult.primaryFileName}
          </h3>
          <p className="mt-1 text-[13px] text-gray-500">
            {preflightResult.uploadType === 'image'
              ? 'Code read from your picture'
              : preflightResult.safeFiles.length > 1
              ? `${preflightResult.safeFiles.length} files · ${formatSize(preflightResult.totalSizeBytes)}`
              : formatSize(preflightResult.totalSizeBytes)}
          </p>
          {leftOutNote(preflightResult) && (
            <p className="mt-1 text-[12px] text-gray-400">{leftOutNote(preflightResult)}</p>
          )}

          {preflightResult.uploadType === 'image' && ocrState?.extractedSnippet && (
            <div className="mt-4 w-full">
              <button
                onClick={() => setShowCode(!showCode)}
                className="text-[13px] font-medium text-[#3f2a24] hover:underline cursor-pointer"
                aria-expanded={showCode}
              >
                {showCode ? 'Hide code' : 'Show code'}
              </button>
              <AnimatePresence>
                {showCode && (
                  <motion.pre
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    className="mt-3 w-full max-h-56 overflow-auto custom-scrollbar text-left rounded-2xl bg-gray-50 border border-gray-100 p-4 font-mono text-[12px] leading-relaxed text-gray-800 whitespace-pre"
                  >
                    {ocrState.extractedSnippet}
                  </motion.pre>
                )}
              </AnimatePresence>
            </div>
          )}

          <button
            onClick={() => onStartReview?.(preflightResult)}
            disabled={isAnalyzing || isLimitReached}
            className={`mt-7 w-full flex items-center justify-center gap-2 py-3 px-6 rounded-full text-[15px] font-semibold transition-colors shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f2a24]/30 ${
              isAnalyzing || isLimitReached
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed shadow-none'
                : 'bg-[#3f2a24] text-white hover:bg-[#2c1d19] cursor-pointer'
            }`}
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Reviewing…</span>
              </>
            ) : isLimitReached ? (
              <span>Daily Scan Limit Reached</span>
            ) : (
              <>
                <span>Start Security Review</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
          <div className="mt-2 w-full">{secondaryButton('Choose Another File')}</div>
        </>
      )}
    </motion.div>
  );
};
