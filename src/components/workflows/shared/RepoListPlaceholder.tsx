import React from 'react';

/**
 * A repository list's outline while it loads for the first time: cards in the same grid or list
 * layout, filling in when the list arrives, instead of a spinner in an empty page.
 */
export function RepoListPlaceholder({ viewStyle, label }: { viewStyle: 'grid' | 'list'; label: string }) {
  const bar = 'rounded-full bg-gray-100 animate-pulse motion-reduce:animate-none';
  const isGrid = viewStyle === 'grid';
  return (
    // Four cards, clipped: shorter than the screen, so the page does not scroll while it shows.
    <div role="status" aria-live="polite" className={`grid grid-cols-1 ${isGrid ? 'md:grid-cols-2' : ''} gap-4 pr-2 pt-3 pl-1 max-h-[45vh] overflow-hidden`}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: 4 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={`bg-white border border-gray-200 rounded-xl ${isGrid ? 'p-5 flex flex-col gap-4' : 'p-4 flex items-center gap-4'}`}
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-10 h-10 rounded-lg bg-gray-100 animate-pulse motion-reduce:animate-none shrink-0" />
            <div className="flex flex-col gap-2 min-w-0 flex-1">
              <div className={`${bar} h-3.5 ${i % 3 === 1 ? 'w-1/3' : 'w-1/2'}`} />
              <div className={`${bar} h-3 w-1/3`} />
            </div>
          </div>
          {isGrid ? (
            <>
              <div className={`${bar} h-3 w-3/4`} />
              <div className="flex justify-end">
                <div className={`${bar} h-6 w-20`} />
              </div>
            </>
          ) : (
            <div className={`${bar} h-8 w-20 shrink-0`} />
          )}
        </div>
      ))}
    </div>
  );
}
