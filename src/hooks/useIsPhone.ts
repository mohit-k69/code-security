import { useEffect, useState } from 'react';

/**
 * A phone: a narrow screen, or a touch screen that is short because it is a phone held sideways.
 * Tablets (an iPad mini is 744px wide upright) and computers are not phones.
 */
export const PHONE_MEDIA_QUERY = '(max-width: 699px), (pointer: coarse) and (max-height: 499px)';

function matchesPhone(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia(PHONE_MEDIA_QUERY).matches;
}

/** True on a phone; follows the screen when it is turned or the window is resized. */
export function useIsPhone(): boolean {
  const [isPhone, setIsPhone] = useState(matchesPhone);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(PHONE_MEDIA_QUERY);
    const update = () => setIsPhone(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return isPhone;
}
