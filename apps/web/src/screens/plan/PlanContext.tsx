import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { usePlaceDnd, type PlaceDnd } from '../../components/dnd/usePlaceDnd';
import { useStore } from '../../state/store';
import { moveAnnouncement, nudgeAnnouncement } from './model';

interface PlanCtx {
  dnd: PlaceDnd;
  /** Move to a day / Later (-1), before `beforeId` when given; announces the result. */
  move(id: string, day: number, beforeId?: string): void;
  /** ↑ / ↓ inside the day; announces the result. */
  nudge(id: string, dir: 1 | -1): void;
  announce(msg: string): void;
}

const Ctx = createContext<PlanCtx | null>(null);

export const usePlan = (): PlanCtx => {
  const c = useContext(Ctx);
  if (!c) throw new Error('usePlan outside PlanProvider');
  return c;
};

const nameOf = (id: string): string => useStore.getState().places.find((p) => p.id === id)?.name ?? id;

/** Put focus back on a control after the list re-rendered (moved DOM nodes lose focus). */
export function refocus(...selectors: string[]): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      for (const sel of selectors) {
        const el = document.querySelector<HTMLElement>(sel);
        if (el) return el.focus();
      }
    }),
  );
}

/** Where focus goes when the control that had it was unmounted: any focusable row/tab of the plan panel. */
function rescueFocus(index: number): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      const rows = [...document.querySelectorAll<HTMLElement>('#panel [data-rove]')];
      (rows[Math.min(index, rows.length - 1)] ?? document.querySelector<HTMLElement>('#panel .tabs [aria-current]'))?.focus();
    }),
  );
}

export function PlanProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState('');
  const announce = useCallback((m: string) => {
    // re-set so that repeating the same text is announced again
    setMsg('');
    requestAnimationFrame(() => setMsg(m));
  }, []);

  const move = useCallback(
    (id: string, day: number, beforeId?: string) => {
      const st = useStore.getState();
      const rowIdx = [...document.querySelectorAll('#panel [data-rove]')].findIndex((r) => r.contains(document.activeElement));
      st.movePlaceTo(id, day, beforeId);
      // the moved row re-mounts (often in another day): its "Move to…" control, else a neighbour
      refocus(`[data-pid="${CSS.escape(id)}"] [data-ctl="move"]`);
      rescueFocus(Math.max(0, rowIdx));
      const after = useStore.getState();
      const list = day < 0 ? after.leftover : (after.assignments[day]?.placeIds ?? []);
      announce(moveAnnouncement(nameOf(id), day, list.indexOf(id) + 1, list.length));
    },
    [announce],
  );

  const nudge = useCallback(
    (id: string, dir: 1 | -1) => {
      const before = useStore.getState();
      const day = before.assignments.findIndex((a) => a.placeIds.includes(id));
      if (day < 0) return;
      const was = before.assignments[day]!.placeIds.indexOf(id);
      before.nudgePlace(id, dir);
      const list = useStore.getState().assignments[day]!.placeIds;
      const now = list.indexOf(id);
      announce(nudgeAnnouncement(nameOf(id), now + 1, list.length, now !== was));
      const pid = `[data-pid="${CSS.escape(id)}"]`;
      const [a, b] = dir === 1 ? ['down', 'up'] : ['up', 'down'];
      refocus(`${pid} [data-ctl="${a}"]:not(:disabled)`, `${pid} [data-ctl="${b}"]:not(:disabled)`, `${pid} [data-ctl="move"]`);
    },
    [announce],
  );

  const dnd = usePlaceDnd({ onDrop: (id, t) => move(id, t.day, t.beforeId) });
  const value = useMemo(() => ({ dnd, move, nudge, announce }), [dnd, move, nudge, announce]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="plan-live">
        {msg}
      </div>
    </Ctx.Provider>
  );
}

/** Roving focus: one `[data-rove]` row of the container is a tab stop, ArrowUp/Down/Home/End move between rows. */
export function useRoving<T extends HTMLElement>(): {
  ref: RefObject<T | null>;
  onKeyDown(e: KeyboardEvent<HTMLElement>): void;
  onFocus(e: FocusEvent<HTMLElement>): void;
} {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const rows = [...(ref.current?.querySelectorAll<HTMLElement>('[data-rove]') ?? [])];
    if (!rows.length || rows.some((r) => r.getAttribute('tabindex') === '0')) return;
    rows[0]!.setAttribute('tabindex', '0');
  });
  const setActive = (host: HTMLElement, row: HTMLElement): void => {
    host.querySelectorAll<HTMLElement>('[data-rove]').forEach((r) => r.setAttribute('tabindex', r === row ? '0' : '-1'));
  };
  return {
    ref,
    onFocus: (e) => {
      const t = e.target as HTMLElement;
      if (t.hasAttribute('data-rove')) setActive(e.currentTarget, t);
    },
    onKeyDown: (e) => {
      const t = e.target as HTMLElement;
      if (!t.hasAttribute('data-rove')) return;
      const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-rove]')];
      const i = rows.indexOf(t);
      const next =
        e.key === 'ArrowDown' ? rows[i + 1] : e.key === 'ArrowUp' ? rows[i - 1] : e.key === 'Home' ? rows[0] : e.key === 'End' ? rows[rows.length - 1] : undefined;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      if (!next) return;
      setActive(e.currentTarget, next);
      next.focus();
    },
  };
}
