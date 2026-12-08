import type { DayAssignment } from '@detour/shared';

/** What manual edits operate on: the day lists and the "Later / didn't fit" bucket. */
export interface Arrangement {
  assignments: DayAssignment[];
  leftover: string[];
}

const strip = (a: Arrangement, id: string): Arrangement => ({
  assignments: a.assignments.map((d) => (d.placeIds.includes(id) ? { ...d, placeIds: d.placeIds.filter((x) => x !== id) } : d)),
  leftover: a.leftover.filter((x) => x !== id),
});

const insertBefore = (list: string[], id: string, beforeId?: string): string[] => {
  const at = beforeId === undefined ? -1 : list.indexOf(beforeId);
  if (at < 0) return [...list, id];
  return [...list.slice(0, at), id, ...list.slice(at)];
};

export const locate = (a: Arrangement, id: string): { day: number; index: number } | { day: -1; index: number } | null => {
  for (let d = 0; d < a.assignments.length; d++) {
    const i = a.assignments[d]!.placeIds.indexOf(id);
    if (i >= 0) return { day: d, index: i };
  }
  const l = a.leftover.indexOf(id);
  return l >= 0 ? { day: -1, index: l } : null;
};

/**
 * Move a place to `toDay` (0-based) or to the leftover (-1), before `beforeId` when that id is in
 * the target list, else at the end. Moving into a locked day is allowed (it is a manual edit).
 * Unknown ids and out-of-range days leave the arrangement unchanged.
 */
export function movePlace(a: Arrangement, id: string, toDay: number, beforeId?: string): Arrangement {
  if (toDay < -1 || toDay >= a.assignments.length) return a;
  const base = strip(a, id);
  if (toDay === -1) return { assignments: base.assignments, leftover: insertBefore(base.leftover, id, beforeId) };
  return {
    assignments: base.assignments.map((d, i) => (i === toDay ? { ...d, placeIds: insertBefore(d.placeIds, id, beforeId) } : d)),
    leftover: base.leftover,
  };
}

/** Swap with the neighbour inside its day; at either end (or in the leftover) nothing changes. */
export function nudge(a: Arrangement, id: string, dir: 1 | -1): Arrangement {
  const loc = locate(a, id);
  if (!loc || loc.day < 0) return a;
  const list = a.assignments[loc.day]!.placeIds;
  const j = loc.index + dir;
  if (j < 0 || j >= list.length) return a;
  const next = list.slice();
  [next[loc.index], next[j]] = [next[j]!, next[loc.index]!];
  return { ...a, assignments: a.assignments.map((d, i) => (i === loc.day ? { ...d, placeIds: next } : d)) };
}

/** Forget a place entirely (deleted from the trip). */
export function removePlace(a: Arrangement, id: string): Arrangement {
  return strip(a, id);
}

/** Put a place into the leftover if it is not placed anywhere yet. */
export function addToLeftover(a: Arrangement, id: string): Arrangement {
  return locate(a, id) ? a : { ...a, leftover: [...a.leftover, id] };
}

export function setLocked(a: Arrangement, day: number, locked: boolean): Arrangement {
  if (day < 0 || day >= a.assignments.length) return a;
  return { ...a, assignments: a.assignments.map((d, i) => (i === day ? { ...d, locked } : d)) };
}

/**
 * Grow with empty unlocked days or shrink. Places of dropped days go to the leftover (appended in
 * day order), locked or not: the planner ignores `previous` entries beyond settings.days, so a
 * dropped locked day's places are simply back in the pool for the next re-plan.
 */
export function resizeDays(a: Arrangement, n: number): Arrangement {
  const days = Math.max(0, Math.floor(n));
  const cur = a.assignments;
  if (cur.length === days) return a;
  if (cur.length < days) {
    return { ...a, assignments: [...cur, ...Array.from({ length: days - cur.length }, (): DayAssignment => ({ placeIds: [], locked: false }))] };
  }
  const dropped = cur.slice(days).flatMap((d) => d.placeIds);
  return { assignments: cur.slice(0, days), leftover: [...a.leftover, ...dropped.filter((id) => !a.leftover.includes(id))] };
}
