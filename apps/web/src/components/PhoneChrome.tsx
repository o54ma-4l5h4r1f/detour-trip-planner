import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useStore } from '../state/store';
import { nextStop, snapStop, STOPS, STOP_LABEL, useSheet } from '../state/sheet';
import { buildPlacePopup, popupState } from '../map/popupFor';

/** Height of the top bar the sheet never covers (matches `--top-h` in styles/app.css, without the safe-area inset). */
const TOP_H = 60;
const MIN_H = 72;

/**
 * Phone: the grab handle on the top edge of the bottom sheet. Drag it (pointer or touch) and the sheet follows the
 * finger, then snaps to the nearest of three stops; tapping or pressing it cycles the stops; ArrowUp / ArrowDown step
 * through them. The sheet itself is sized by CSS from `body[data-sheet]` (see the phone section of styles/app.css).
 */
export function SheetHandle() {
  const stop = useSheet((s) => s.stop);
  const setStop = useSheet((s) => s.setStop);
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y0: number; h0: number; y: number; t: number; v: number; h: number; moved: boolean } | null>(null);
  const swallow = useRef(false);
  const maxH = (): number => window.innerHeight - TOP_H;

  const onDown = (e: PointerEvent<HTMLButtonElement>): void => {
    const r = ref.current!.getBoundingClientRect();
    const h0 = window.innerHeight - (r.top + 22);
    drag.current = { y0: e.clientY, h0, y: e.clientY, t: e.timeStamp, v: 0, h: h0, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: PointerEvent<HTMLButtonElement>): void => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientY - d.y0) < 6) return;
    d.moved = true;
    d.h = Math.max(MIN_H, Math.min(maxH(), d.h0 - (e.clientY - d.y0)));
    const dt = Math.max(1, e.timeStamp - d.t);
    d.v = (e.clientY - d.y) / dt;
    d.y = e.clientY;
    d.t = e.timeStamp;
    document.body.dataset.dragging = 'true';
    document.body.style.setProperty('--sheet-h', `min(${d.h}px, var(--sheet-full))`);
  };
  const end = (e: PointerEvent<HTMLButtonElement>): void => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (!d.moved) return;
    swallow.current = true; // the click that follows a drag is not a tap
    setTimeout(() => (swallow.current = false), 0);
    delete document.body.dataset.dragging;
    document.body.style.removeProperty('--sheet-h');
    setStop(snapStop(d.h / maxH(), d.v));
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>): void => {
    const i = STOPS.indexOf(stop);
    if (e.key === 'ArrowUp' && i < STOPS.length - 1) setStop(STOPS[i + 1]!);
    else if (e.key === 'ArrowDown' && i > 0) setStop(STOPS[i - 1]!);
    else return;
    e.preventDefault();
  };
  const next = nextStop(stop);
  return (
    <div id="grab" ref={ref}>
      <button
        type="button"
        data-testid="sheet-handle"
        aria-label={`Panel is ${STOP_LABEL[stop]}. Activate for ${STOP_LABEL[next]}`}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={end}
        onPointerCancel={end}
        onClick={() => !swallow.current && setStop(next)}
        onKeyDown={onKey}
      >
        <i aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * Phone: what the map popup is on larger screens, as a small card docked on top of the sheet (a popup on the map would
 * sit behind the sheet). Same content and actions as the popup (map/popup.ts).
 */
export function PhoneDetail() {
  const id = useSheet((s) => s.detail);
  const close = useSheet((s) => s.closeDetail);
  const place = useStore((s) => (id ? s.places.find((p) => p.id === id) : undefined));
  const stays = useStore((s) => s.stays);
  const plan = useStore((s) => s.plan);
  const host = useRef<HTMLDivElement>(null);
  const [n, setN] = useState(0);
  // rebuilt only when something the popup shows changed
  const key = place ? `${place.name}|${place.category}|${place.mustSee}|${place.address ?? ''}|${JSON.stringify(popupState(place))}|${stays.length}|${plan ? 1 : 0}` : '';
  useLayoutEffect(() => {
    const el = host.current;
    if (!el || !place) return;
    el.replaceChildren(buildPlacePopup(place));
    setN((x) => x + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (id && !place) close();
  }, [id, place, close]);
  if (!id || !place) return null;
  return (
    <section id="pdetail" className="card" aria-label={`Details: ${place.name}`} data-n={n}>
      <button type="button" className="x" aria-label="Close details" onClick={close}>
        ×
      </button>
      <div ref={host} />
    </section>
  );
}
