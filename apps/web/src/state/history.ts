import { create } from 'zustand';
import type { Category, DayAssignment, Place, Settings, Stay } from '@detour/shared';
import type { State } from './store';

/**
 * Undo / redo of the user's own edits to the plan arrangement and its settings.
 *
 * An entry holds two snapshots of the USER-OWNED trip state only (order, locks, dwell, hold, stays, settings without
 * the derived taxi tariff, must-see and type overrides, places added from Discover). Timing, travel times, weather,
 * enrichment and FX are derived or background data: they are never part of a snapshot, so a background update between
 * an edit and its undo can neither be undone nor corrupted. Restoring re-derives timing with `reschedule`
 * (state/tripSlice.ts `applySnapshot`).
 */
export interface PlaceEdit {
  mustSee: boolean;
  category: Category;
  categorySource: Place['categorySource'];
}

export interface UserSnapshot {
  assignments: DayAssignment[];
  leftover: string[];
  dwellOverrides: Record<string, number>;
  hold: string[];
  stays: Stay[];
  settings: Omit<Settings, 'taxi'>;
  manualEdits: boolean;
  /** Places whose must-see flag or type the user has changed (ever, in this history): their values at that moment. */
  placeEdits: Record<string, PlaceEdit>;
  /** Places added from Discover (full records: removing one is undoable). */
  added: Place[];
}

export interface HistoryEntry {
  label: string;
  /** The place the action was about (focus returns to its control). */
  pid?: string;
  /** Rapid repeats with the same key within COALESCE_MS are one step. */
  key?: string;
  t: number;
  before: UserSnapshot;
  after: UserSnapshot;
}

export const MAX_HISTORY = 50;
export const COALESCE_MS = 800;

interface HistoryState {
  past: HistoryEntry[];
  future: HistoryEntry[];
  /** Polite live text of the last undo / redo. */
  said: string;
  /** The brief "Moved … · Undo" line after a manual move; `n` makes repeats distinct. */
  toast: { text: string; n: number } | null;
}

export const useHistory = create<HistoryState>()(() => ({ past: [], future: [], said: '', toast: null }));

/** Ids whose must-see / type the user touched: their values are captured in every later snapshot. */
const touched = new Set<string>();
export const touchPlace = (id: string): void => void touched.add(id);

export function snapshotOf(s: Pick<State, 'assignments' | 'leftover' | 'dwellOverrides' | 'hold' | 'stays' | 'settings' | 'manualEdits' | 'places'>): UserSnapshot {
  const { taxi: _t, ...settings } = s.settings;
  const placeEdits: Record<string, PlaceEdit> = {};
  const added: Place[] = [];
  for (const p of s.places) {
    if (touched.has(p.id)) placeEdits[p.id] = { mustSee: !!p.mustSee, category: p.category, categorySource: p.categorySource };
    if (p.source === 'discover') added.push(p);
  }
  return {
    assignments: s.assignments,
    leftover: s.leftover,
    dwellOverrides: s.dwellOverrides,
    hold: s.hold,
    stays: s.stays,
    settings,
    manualEdits: s.manualEdits,
    placeEdits,
    added,
  };
}

export const sameSnapshot = (a: UserSnapshot, b: UserSnapshot): boolean => JSON.stringify(a) === JSON.stringify(b);

export interface RecordOpts {
  /** Human label without verb prefix: "move Blue Café to Day 2". */
  label: string;
  pid?: string;
  key?: string;
  /** Text of the brief toast ("Moved Blue Café to Day 2"). */
  toast?: string;
}

let depth = 0;
let clock: () => number = Date.now;
/** Tests: a controllable clock. */
export const setHistoryClock = (c: (() => number) | null): void => {
  clock = c ?? Date.now;
};

/**
 * Run `fn` (a store action) and record it as one undo step when it changed the user-owned state. Nested recorded
 * actions (an action that calls another) collapse into the outer one.
 */
export function recordAction(get: () => State, o: RecordOpts, fn: () => void): void {
  if (depth > 0) return fn();
  const before = snapshotOf(get());
  depth++;
  try {
    fn();
  } finally {
    depth--;
  }
  const after = snapshotOf(get());
  if (sameSnapshot(before, after)) return;
  const now = clock();
  const h = useHistory.getState();
  const last = h.past[h.past.length - 1];
  let past: HistoryEntry[];
  if (o.key && last && last.key === o.key && h.future.length === 0 && now - last.t <= COALESCE_MS) {
    const merged: HistoryEntry = { ...last, label: o.label, t: now, after };
    past = sameSnapshot(merged.before, merged.after) ? h.past.slice(0, -1) : [...h.past.slice(0, -1), merged];
  } else {
    const e: HistoryEntry = { label: o.label, t: now, before, after, ...(o.pid ? { pid: o.pid } : {}), ...(o.key ? { key: o.key } : {}) };
    past = [...h.past, e].slice(-MAX_HISTORY);
  }
  useHistory.setState({ past, future: [], ...(o.toast ? { toast: { text: o.toast, n: (h.toast?.n ?? 0) + 1 } } : {}) });
}

export function clearHistory(): void {
  touched.clear();
  useHistory.setState({ past: [], future: [], said: '', toast: null });
}

export const dismissToast = (): void => useHistory.setState({ toast: null });

// ───────── persistence (sessionStorage, next to the trip; see state/persist.ts) ─────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

function validSnapshot(v: unknown): v is UserSnapshot {
  if (!isObj(v)) return false;
  return (
    Array.isArray(v.assignments) &&
    v.assignments.every((a) => isObj(a) && strs(a.placeIds) && typeof a.locked === 'boolean') &&
    strs(v.leftover) &&
    isObj(v.dwellOverrides) &&
    strs(v.hold) &&
    Array.isArray(v.stays) &&
    isObj(v.settings) &&
    typeof v.manualEdits === 'boolean' &&
    isObj(v.placeEdits) &&
    Array.isArray(v.added)
  );
}

export function serializeHistory(h: Pick<HistoryState, 'past' | 'future'> = useHistory.getState()): string {
  return JSON.stringify({ v: 1, past: h.past, future: h.future });
}

/** Parse a stored blob; anything damaged yields an empty history. */
export function parseHistory(raw: string): { past: HistoryEntry[]; future: HistoryEntry[] } {
  try {
    const j: unknown = JSON.parse(raw);
    if (!isObj(j) || j.v !== 1) return { past: [], future: [] };
    const ok = (a: unknown): HistoryEntry[] =>
      (Array.isArray(a) ? a : []).filter(
        (e): e is HistoryEntry => isObj(e) && typeof e.label === 'string' && e.label.length < 300 && typeof e.t === 'number' && validSnapshot(e.before) && validSnapshot(e.after),
      );
    return { past: ok(j.past).slice(-MAX_HISTORY), future: ok(j.future).slice(-MAX_HISTORY) };
  } catch {
    return { past: [], future: [] };
  }
}

export function loadHistory(h: { past: HistoryEntry[]; future: HistoryEntry[] }): void {
  touched.clear();
  for (const e of [...h.past, ...h.future]) for (const sn of [e.before, e.after]) for (const id of Object.keys(sn.placeEdits)) touched.add(id);
  useHistory.setState({ past: h.past, future: h.future, said: '', toast: null });
}

/** Keep only the newest half of both stacks (a full sessionStorage): returns false when nothing is left to drop. */
export function trimHistory(): boolean {
  const { past, future } = useHistory.getState();
  if (past.length + future.length === 0) return false;
  useHistory.setState({ past: past.slice(Math.ceil(past.length / 2)), future: future.slice(0, Math.floor(future.length / 2)) });
  return true;
}
