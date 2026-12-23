import React from 'react';
import { CodeXml, CheckCircle2 } from 'lucide-react';

interface MainTabsProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  reviewCount: number;
}

const BROWN = '#3f2a24';
const SLOT = '#efebe7';
const INK = '#44403c';

/** Number of saved reviews, shown inside the Reviews tab. */
function CountBadge({ count, selected }: { count: number; selected: boolean }) {
  if (count <= 0) return null;
  return (
    <span
      className="cody-tab-badge min-w-[22px] h-5 px-1.5 rounded-full text-[12px] font-semibold inline-flex items-center justify-center"
      style={{ background: selected ? 'rgba(255,255,255,0.2)' : '#e2ddd8' }}
    >
      {count}
    </span>
  );
}

// Computer: two separate pills, centred under the header, with a brown fill that slides to the
// chosen one. Each pill has a fixed width so the fill knows where to go.
const DESKTOP_TABS = [
  { id: 'new', label: 'New review', Icon: CodeXml, width: 148, left: 0 },
  { id: 'reviewed', label: 'Reviews', Icon: CheckCircle2, width: 142, left: 160 },
] as const;

export function DesktopMainTabs({ activeTab, setActiveTab, reviewCount }: MainTabsProps) {
  const current = DESKTOP_TABS.find((t) => t.id === activeTab) ?? DESKTOP_TABS[0];
  return (
    <nav id="main-tabs" aria-label="Main" className="relative flex gap-3">
      {DESKTOP_TABS.map((t) => (
        <span
          key={`slot-${t.id}`}
          aria-hidden="true"
          className="absolute top-0 h-10 rounded-full"
          style={{ left: t.left, width: t.width, background: SLOT }}
        />
      ))}
      <span
        aria-hidden="true"
        className="cody-tab-slide absolute top-0 h-10 rounded-full shadow-[0_2px_8px_rgba(63,42,36,0.28)]"
        style={{ left: current.left, width: current.width, background: BROWN }}
      />
      {DESKTOP_TABS.map(({ id, label, Icon, width }) => {
        const selected = activeTab === id;
        return (
          <button
            key={id}
            id={`main-tab-${id}`}
            type="button"
            onClick={() => setActiveTab(id)}
            aria-current={selected ? 'page' : undefined}
            className="cody-tab relative flex items-center justify-center gap-2 h-10 rounded-full text-[14px] font-medium cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f2a24] focus-visible:ring-offset-2"
            style={{ width, color: selected ? '#ffffff' : INK }}
          >
            <Icon className="w-4 h-4 shrink-0" strokeWidth={id === 'new' ? 2.2 : 2} aria-hidden="true" />
            <span>{label}</span>
            {id === 'reviewed' && <CountBadge count={reviewCount} selected={selected} />}
          </button>
        );
      })}
    </nav>
  );
}

// Phone: the chosen pill grows a little sideways (same height), the other gets a little narrower.
export function PhoneMainTabs({ activeTab, setActiveTab, reviewCount }: MainTabsProps) {
  return (
    <nav id="main-tabs-phone" aria-label="Main" className="flex items-center gap-3 w-full">
      {DESKTOP_TABS.map(({ id, label, Icon }) => {
        const selected = activeTab === id;
        return (
          <button
            key={id}
            id={`main-tab-phone-${id}`}
            type="button"
            onClick={() => setActiveTab(id)}
            aria-current={selected ? 'page' : undefined}
            className="cody-ptab flex items-center justify-center gap-2 h-[42px] min-w-0 rounded-full text-[14px] font-semibold whitespace-nowrap cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#3f2a24] focus-visible:ring-offset-2"
            style={{
              flexBasis: 0,
              flexGrow: selected ? 54 : 46,
              background: selected ? BROWN : SLOT,
              color: selected ? '#ffffff' : INK,
              boxShadow: selected ? '0 3px 10px rgba(63,42,36,0.25)' : '0 0 0 rgba(63,42,36,0)',
            }}
          >
            <Icon className="w-4 h-4 shrink-0" strokeWidth={id === 'new' ? 2.2 : 2} aria-hidden="true" />
            <span>{label}</span>
            {id === 'reviewed' && <CountBadge count={reviewCount} selected={selected} />}
          </button>
        );
      })}
    </nav>
  );
}
