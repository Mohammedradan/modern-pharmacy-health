import { useEffect, useState } from 'react';

/**
 * One layout per viewport. The media query result is mirrored into state so the
 * screen mounts either a table or a card list — never both — which keeps the
 * accessible name and the numbers from being announced twice.
 */
export function useNarrowReports(query = '(max-width: 820px)'): boolean {
  const [narrow, setNarrow] = useState(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia(query).matches,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(query);
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return narrow;
}
