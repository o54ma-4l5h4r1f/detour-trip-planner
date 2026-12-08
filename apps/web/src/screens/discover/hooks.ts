import { useEffect, useState, type RefObject } from 'react';
import { getPlaces } from '../../services/places';
import { CandidateFetcher, getFetcher } from './fetcher';

/** The session's fetcher: results stay cached when Discover is left and opened again. */
export const appFetcher = (): CandidateFetcher => getFetcher(() => new CandidateFetcher({ provider: getPlaces }));

/** Whole seconds since `since` (ms), ticking once a second; null when not waiting. */
export function useElapsed(since: number | null): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  return since === null ? null : Math.max(0, Math.floor((now - since) / 1000));
}

/** Latches true once the element is near the viewport (or any scroll container of it). */
export function useSeen(ref: RefObject<Element | null>): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (seen || !el) return;
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setSeen(true);
          io.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen, ref]);
  return seen;
}
