import React, { useEffect, useRef, useState } from 'react';
import { type ScanQuota, formatTimeUntil } from '../../lib/scanQuota';

/** The time now, refreshed once a minute while a reset time is known (for "frees up in 1h 8m"). */
function useMinuteClock(resetsAt: Date | null | undefined): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!resetsAt) return;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, [resetsAt]);
  return now;
}

/** One line on when the daily limit moves. The limit is a rolling 24-hour window, enforced by the server. */
export function scanLimitCaption(quota: ScanQuota | null, now: Date = new Date()): string {
  if (!quota) return 'Scans reset on a rolling 24-hour basis';
  const nextScanIn = formatTimeUntil(quota.resetsAt, now);
  if (quota.remaining <= 0) return nextScanIn ? `Next scan in ${nextScanIn}` : 'Limit reached · try again later';
  if (quota.used > 0 && nextScanIn) return `1 more frees up in ${nextScanIn}`;
  return `${quota.limit} scans every 24 hours`;
}

/** Computer: a small card in the bottom-right corner. */
export function DesktopScanLimit({ quota }: { quota: ScanQuota | null }) {
  const now = useMinuteClock(quota?.resetsAt);
  const limitReached = quota !== null && quota.remaining <= 0;
  const usedPercent = quota && quota.limit > 0 ? Math.min(100, (quota.used / quota.limit) * 100) : 0;

  return (
    <div
      id="scan-quota-card"
      className="hidden md:flex fixed right-8 bottom-7 z-20 w-[260px] flex-col gap-2 rounded-2xl border border-[#e7e3df] bg-white px-4 py-3 shadow-[0_8px_24px_rgba(28,25,23,0.08)]"
    >
      <div className="flex items-center justify-between gap-4 text-[13px]">
        <span className="text-[#6b6560]">Scans today</span>
        <span className="font-semibold text-gray-900">{quota ? `${quota.remaining} / ${quota.limit} left` : '—'}</span>
      </div>
      <div
        className="w-full h-[5px] rounded-full bg-[#e7e3df] overflow-hidden"
        role="progressbar"
        aria-label="Scans used in the last 24 hours"
        aria-valuemin={0}
        aria-valuemax={quota?.limit ?? 0}
        aria-valuenow={quota?.used ?? 0}
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ${limitReached ? 'bg-amber-500' : 'bg-emerald-500'}`}
          style={{ width: `${usedPercent}%` }}
        />
      </div>
      <p className="text-[13px] text-[#6b6560]">{scanLimitCaption(quota, now)}</p>
    </div>
  );
}

const OPEN_MS = 3800;
const LINGER_MS = 1800;

/**
 * Phone: a small circle with the scans left ("8/10"). After a scan it opens leftwards to say what
 * changed, then closes again showing the new number. Tapping it shows the details too.
 * `pinned`: always shown (home and Reviews); elsewhere it only appears after a scan.
 */
export function PhoneScanLimit({ quota, pinned }: { quota: ScanQuota | null; pinned: boolean }) {
  const now = useMinuteClock(quota?.resetsAt);
  const [open, setOpen] = useState(false);
  const [justScanned, setJustScanned] = useState(false);
  const [lingering, setLingering] = useState(false);
  const [openWidth, setOpenWidth] = useState(316);
  const timers = useRef<number[]>([]);
  const previousUsed = useRef<number | null>(null);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };

  const showDetails = (afterScan: boolean) => {
    clearTimers();
    setOpenWidth(Math.max(200, Math.min(316, window.innerWidth - 32)));
    setJustScanned(afterScan);
    setOpen(true);
    setLingering(true);
    timers.current.push(window.setTimeout(() => setOpen(false), OPEN_MS));
    timers.current.push(window.setTimeout(() => setLingering(false), OPEN_MS + LINGER_MS));
  };

  // A scan was counted: the server's "used" went up since the last time we heard from it.
  useEffect(() => {
    const used = quota?.used ?? null;
    if (used !== null && previousUsed.current !== null && used > previousUsed.current) showDetails(true);
    previousUsed.current = used;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quota?.used]);

  useEffect(() => clearTimers, []);

  if (!quota) return null;
  const visible = pinned || lingering;
  const { remaining, limit } = quota;
  const headline = justScanned
    ? `Scan finished · ${remaining} of ${limit} left`
    : remaining <= 0 ? 'No scans left today' : `${remaining} of ${limit} scans left today`;

  return (
    <div
      id="scan-limit-phone"
      aria-hidden={!visible}
      className={`cody-limit md:hidden fixed right-4 bottom-6 z-30 h-14 box-border rounded-full border-2 border-[#1c1917] bg-[#FAFAFA] shadow-[0_6px_16px_rgba(28,25,23,0.12)] overflow-hidden flex items-center justify-end ${visible ? 'opacity-100' : 'opacity-0 translate-y-2 pointer-events-none'}`}
      style={{ width: open ? openWidth : 56 }}
    >
      <div
        className="cody-limit-text flex-1 min-w-0 pl-[18px] whitespace-nowrap overflow-hidden flex flex-col gap-0.5"
        style={{ opacity: open ? 1 : 0, transitionDelay: open ? '0.18s' : '0s' }}
        role="status"
        aria-live="polite"
      >
        <span className="text-[13px] font-semibold text-gray-900 truncate">{headline}</span>
        <span className="text-[13px] text-[#6b6560] truncate">{scanLimitCaption(quota, now)}</span>
      </div>
      <button
        id="scan-limit-phone-btn"
        type="button"
        tabIndex={visible ? 0 : -1}
        onClick={() => {
          if (open) {
            clearTimers();
            setOpen(false);
            setLingering(false);
          } else {
            showDetails(false);
          }
        }}
        aria-expanded={open}
        aria-label={`${remaining} of ${limit} scans left today. Show details`}
        className="flex-none w-[52px] h-[52px] rounded-full flex items-center justify-center text-[14px] font-bold tracking-tight cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f2a24]"
        style={{ color: remaining <= 0 ? '#b45309' : '#15803d' }}
      >
        {remaining}/{limit}
      </button>
    </div>
  );
}
