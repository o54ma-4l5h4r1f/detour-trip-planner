import { useLayoutEffect, useRef } from 'react';
import { useStore } from '../state/store';

/**
 * Shown when the trip is too large for sessionStorage: a reload would lose it. Non-blocking: it sits in the
 * bottom-left corner and the panel / board make room above it (`--pn-h`, see app.css), so it never covers a control.
 */
export function PersistNote() {
  const failed = useStore((s) => s.persistFailed);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!failed || !el) return undefined;
    const body = document.body;
    const sync = (): void => body.style.setProperty('--pn-h', `${el.offsetHeight + 10}px`);
    sync();
    body.dataset.persist = 'on';
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      delete body.dataset.persist;
      body.style.removeProperty('--pn-h');
    };
  }, [failed]);
  if (!failed) return null;
  return (
    <div ref={ref} className="note persist-note" role="status" data-testid="persist-note">
      This trip is too large to keep after a reload — save it to a file (Trip ▾ → Save trip to file).
    </div>
  );
}
