import { useScanLinePlace } from '../lib/scanLine';

/**
 * Shown on any screen while a scan waits in line (many scans running at once). The scan
 * starts by itself; the person only needs to keep the tab open.
 */
export function ScanLineNotice() {
  const place = useScanLinePlace();
  if (!place) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex max-w-md items-start gap-3 rounded-2xl border border-gray-200 bg-white px-4 py-3 shadow-lg"
      >
        <span className="relative mt-1.5 flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 animate-ping motion-reduce:animate-none" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
        </span>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold text-gray-900">
            You&apos;re number {place.position} in line
          </p>
          <p className="mt-0.5 text-[13px] leading-snug text-gray-600">
            Lots of people are scanning right now. Your scan will start by itself. Keep this tab open.
          </p>
        </div>
      </div>
    </div>
  );
}
