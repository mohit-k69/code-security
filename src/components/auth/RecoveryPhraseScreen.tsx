import { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Check, Copy, KeyRound, Loader2 } from 'lucide-react';
import { CodeVibeIcon } from '../common/CodeVibeLogo';
import type { RecoveryPhraseView } from '../../hooks/useRecoveryPhrase';

/** The notice the product brief asks for, word for word, right under the phrase. */
export const RECOVERY_PHRASE_NOTICE = 'Please save this code phrase for recovery process.';

interface RecoveryPhraseScreenProps {
  view: Exclude<RecoveryPhraseView, { kind: 'hidden' }>;
  onDone: () => void;
  onRetry: () => void;
  onNotNow: () => void;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back below (some browsers refuse the clipboard API outside a secure context).
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    document.body.removeChild(area);
    return copied;
  } catch {
    return false;
  }
}

/**
 * Full-screen page shown once, right after sign-up: the 5-word recovery phrase, the notice, and
 * Copy + Done. Nothing else in the app is reachable until Done. After Done the phrase is never
 * shown again, anywhere.
 */
export function RecoveryPhraseScreen({ view, onDone, onRetry, onNotNow }: RecoveryPhraseScreenProps) {
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(resetTimer.current), []);

  // A new phrase (after Try again) starts with a fresh Copy button.
  const phrase = view.kind === 'show' ? view.words.join(' ') : '';
  useEffect(() => setCopyState('idle'), [phrase]);

  const handleCopy = async () => {
    if (!phrase) return;
    const copied = await copyText(phrase);
    setCopyState(copied ? 'copied' : 'failed');
    window.clearTimeout(resetTimer.current);
    if (copied) resetTimer.current = window.setTimeout(() => setCopyState('idle'), 2500);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="recovery-phrase-title"
      data-testid="recovery-phrase-screen"
      className="fixed inset-0 z-[100] bg-white overflow-y-auto font-sans antialiased"
    >
      <div className="min-h-[100dvh] w-full flex flex-col items-center justify-center px-6 py-10">
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25 }}
          className="w-full max-w-[440px] flex flex-col items-center text-center"
        >
          <div className="flex items-center gap-3 mb-8">
            <CodeVibeIcon size={30} variant="dark" className="shrink-0" />
            <span className="font-bold text-[26px] text-[#3A2722] tracking-tight leading-none">Cody</span>
          </div>

          <div className="w-14 h-14 rounded-full bg-[#3A2722]/10 flex items-center justify-center mb-5">
            <KeyRound className="w-7 h-7 text-[#3A2722]" />
          </div>

          <h1 id="recovery-phrase-title" className="text-[26px] lg:text-[24px] font-bold text-gray-900 mb-2">
            Your recovery phrase
          </h1>
          <p className="text-[15px] lg:text-[14px] text-gray-500 leading-relaxed mb-6 max-w-[380px]">
            If you forget your password, your email and these 5 words get you back into your account.
            They are shown only this once.
          </p>

          {view.kind === 'failed' ? (
            <div className="w-full flex flex-col items-center" data-testid="recovery-phrase-failed">
              <p className="text-[14px] text-red-600 mb-6 max-w-[360px]">{view.message}</p>
              <button
                type="button"
                onClick={onRetry}
                className="w-full h-[48px] rounded-full bg-[#3f2a24] text-white text-[15px] font-semibold hover:bg-[#2c1d19] transition-colors cursor-pointer"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={onNotNow}
                className="mt-3 text-[14px] font-medium text-gray-500 hover:text-gray-800 transition-colors py-2 cursor-pointer"
              >
                Not now
              </button>
            </div>
          ) : (
            <>
              {view.kind === 'show' && view.replaced && (
                <p className="text-[13px] text-amber-700 bg-amber-50 border border-amber-100 rounded-xl px-4 py-2.5 mb-4 w-full">
                  Done wasn't pressed last time, so this is a new phrase. Any earlier one no longer works.
                </p>
              )}

              {/* ph-no-capture keeps the words out of any analytics recording. */}
              <div
                className="ph-no-capture w-full rounded-2xl border border-[#EBDCD4] bg-[#FAF6F4] p-4 min-h-[124px] flex items-center justify-center"
                data-testid="recovery-phrase-words"
              >
                {view.kind === 'loading' ? (
                  <span className="inline-flex items-center gap-2 text-[14px] text-gray-500">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Creating your phrase…
                  </span>
                ) : (
                  <ol className="flex flex-wrap justify-center gap-2 m-0 p-0 list-none">
                    {view.words.map((word, index) => (
                      <li
                        key={`${index}-${word}`}
                        className="flex items-center gap-2 bg-white border border-[#EBDCD4] rounded-xl px-3.5 py-2.5"
                      >
                        <span className="text-[12px] font-medium text-gray-400 tabular-nums" aria-hidden="true">
                          {index + 1}
                        </span>
                        <span className="font-mono text-[17px] font-semibold text-[#3A2722]">{word}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>

              <p className="text-[15px] lg:text-[14px] font-semibold text-gray-800 mt-4 mb-6" data-testid="recovery-phrase-notice">
                {RECOVERY_PHRASE_NOTICE}
              </p>

              <div className="w-full flex gap-3">
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={view.kind !== 'show'}
                  data-testid="recovery-phrase-copy"
                  className="flex-1 h-[48px] inline-flex items-center justify-center gap-2 rounded-full border border-gray-200 bg-white text-[15px] font-semibold text-gray-800 hover:bg-gray-50 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {copyState === 'copied' ? (
                    <>
                      <Check className="w-4 h-4 text-emerald-600" /> Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" /> Copy
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={onDone}
                  disabled={view.kind !== 'show' || view.saving}
                  data-testid="recovery-phrase-done"
                  className="flex-1 h-[48px] inline-flex items-center justify-center gap-2 rounded-full bg-[#3f2a24] text-white text-[15px] font-semibold hover:bg-[#2c1d19] transition-colors cursor-pointer disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
                >
                  {view.kind === 'show' && view.saving ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Saving…
                    </>
                  ) : (
                    'Done'
                  )}
                </button>
              </div>

              {copyState === 'failed' && (
                <p className="text-[13px] text-red-600 mt-3">Couldn't copy. Write the words down instead.</p>
              )}
              {view.kind === 'show' && view.error && (
                <p className="text-[13px] text-red-600 mt-3" role="alert">{view.error}</p>
              )}
            </>
          )}
        </motion.div>
      </div>
    </div>
  );
}
