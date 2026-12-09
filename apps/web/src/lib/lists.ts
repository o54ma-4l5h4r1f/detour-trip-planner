/**
 * Google Maps lists on places: names, merge/dedupe across lists and files, and the list filter.
 * Lists are user data and session-only like the places themselves.
 */
import { mapsUrlFor, type Place } from '@detour/shared';
import { fnv1a } from '@detour/providers';

export const STARRED = 'Starred';
export const LABELLED = 'Labelled';
export const MAX_LISTS_PER_PLACE = 30;
export const MAX_LIST_NAME = 80;
export const MAX_NOTE = 1000;

/** Chip a list name belongs to: all "Labelled: Home" / "Labelled: Work" labels share the "Labelled" chip. */
export const listGroup = (name: string): string => (name.startsWith(`${LABELLED}: `) || name === LABELLED ? LABELLED : name);

export const cleanListName = (s: string): string => s.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LIST_NAME);
export const cleanNote = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, MAX_NOTE);

const normName = (s: string): string => s.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();
const r4 = (n: number): string => n.toFixed(4);

/** Stable id for a place that has neither a cid, an ftid nor coordinates (a CSV row known by name only). */
export const nameId = (name: string): string => `nm:${fnv1a(normName(name)).toString(16)}`;

/** Identity keys of a place, strongest first: cid, ftid, then normalised name + coordinates rounded to ~11 m. */
export function placeKeys(p: Pick<Place, 'cid' | 'ftid' | 'name' | 'coords'>): string[] {
  const k: string[] = [];
  if (p.cid) k.push(`cid:${p.cid}`);
  if (p.ftid) k.push(`ftid:${p.ftid}`);
  if (p.coords) k.push(`nc:${normName(p.name)}|${r4(p.coords.lat)},${r4(p.coords.lng)}`);
  else if (!p.cid && !p.ftid) k.push(`n:${normName(p.name)}`);
  return k;
}

const union = (a: readonly string[] | undefined, b: readonly string[] | undefined): string[] | undefined => {
  const out = [...new Set([...(a ?? []), ...(b ?? [])])].slice(0, MAX_LISTS_PER_PLACE);
  return out.length > 0 ? out : undefined;
};

/** One place from two sightings of it: coordinates and ids of whichever has them, lists united, notes joined. */
export function mergeTwo(a: Place, b: Place): Place {
  const keep = a.coords || !b.coords ? a : b; // the one with coordinates leads
  const other = keep === a ? b : a;
  const out: Place = { ...keep };
  for (const f of ['cid', 'ftid', 'address', 'countryCode', 'city', 'region', 'savedAt'] as const) if (!out[f] && other[f]) out[f] = other[f] as never;
  const lists = union(a.lists, b.lists);
  if (lists) out.lists = lists;
  const notes = [...new Set([a.note, b.note].filter((x): x is string => !!x))];
  if (notes.length > 0) out.note = cleanNote(notes.join('\n'));
  if (a.mustSee || b.mustSee) out.mustSee = true;
  if (out.cid) out.mapsUrl = mapsUrlFor({ cid: out.cid, coords: out.coords, name: out.name });
  return out;
}

export interface Merged {
  places: Place[];
  unresolved: Place[];
  /** Incoming entries that were the same place as one already present. */
  duplicates: number;
}

/**
 * Merge `incoming` into `base` (both may hold located and name-only places). Dedupe: cid, then ftid, then name +
 * rounded coordinates (or name for name-only). Two different cids/ftids are never merged on the weaker key.
 */
export function mergePlaces(base: readonly Place[], incoming: readonly Place[]): Merged {
  const out: Place[] = [];
  const index = new Map<string, number>();
  let duplicates = 0;
  const conflict = (x: Place, y: Place): boolean => (!!x.cid && !!y.cid && x.cid !== y.cid) || (!!x.ftid && !!y.ftid && x.ftid !== y.ftid);
  const add = (p: Place, counted: boolean): void => {
    const keys = placeKeys(p);
    let at = -1;
    for (const k of keys) {
      const hit = index.get(k);
      if (hit === undefined) continue;
      if ((k.startsWith('nc:') || k.startsWith('n:')) && conflict(p, out[hit]!)) continue;
      at = hit;
      break;
    }
    if (at < 0) {
      out.push(p);
      at = out.length - 1;
    } else {
      if (counted) duplicates++;
      out[at] = mergeTwo(out[at]!, p);
    }
    for (const k of placeKeys(out[at]!)) index.set(k, at);
    for (const k of keys) if (!index.has(k)) index.set(k, at);
  };
  for (const p of base) add(p, false);
  for (const p of incoming) add(p, true);
  return { places: out.filter((p) => p.coords), unresolved: out.filter((p) => !p.coords), duplicates };
}

// ───────────── presentation ─────────────

/** Closed set of pin shape classes (never built from data): lets lists be told apart without relying on colour. */
export type PinShape = '' | 'lw' | 'lf' | 'lt' | 'll' | 'lo';
const lower = (s: string): string => s.toLocaleLowerCase();
export function listShape(name: string): PinShape {
  const g = lower(listGroup(name));
  if (g === lower(STARRED)) return '';
  if (g === 'want to go') return 'lw';
  if (/^favou?rite/.test(g)) return 'lf';
  if (g === 'travel plans') return 'lt';
  if (g === lower(LABELLED)) return 'll';
  return 'lo';
}
export const SHAPE_ORDER: PinShape[] = ['', 'lw', 'lf', 'lt', 'll', 'lo'];
/** The pin shape of a place: its most specific built-in list, else a generic ring for custom lists, else plain. */
export function pinShape(p: Pick<Place, 'lists'>): PinShape {
  const shapes = (p.lists ?? []).map(listShape);
  if (shapes.length === 0) return '';
  return SHAPE_ORDER.find((s) => s !== '' && shapes.includes(s) && s !== 'lo') ?? (shapes.includes('lo') ? 'lo' : '');
}
/** Glyph shown on a list chip / badge. */
export function listGlyph(name: string): string {
  return { '': '★', lw: '⚑', lf: '♥', lt: '✈', ll: '⌂', lo: '◆' }[listShape(name)];
}

// ───────────── list filter ─────────────

export interface ListCount {
  name: string;
  count: number;
}

/** Chips: one per list group with the number of places on it (a place on two lists counts for both). */
export function listCounts(places: readonly Pick<Place, 'lists'>[]): ListCount[] {
  const m = new Map<string, number>();
  for (const p of places) for (const g of new Set((p.lists ?? []).map(listGroup))) m.set(g, (m.get(g) ?? 0) + 1);
  const order = (n: string): number => (n === STARRED ? 0 : n === LABELLED ? 99 : 1);
  return [...m].map(([name, count]) => ({ name, count })).sort((a, b) => order(a.name) - order(b.name) || b.count - a.count || a.name.localeCompare(b.name));
}

export const anyList = (sel: Record<string, boolean>): boolean => Object.values(sel).some(Boolean);

/** True when no list is selected, or the place is on at least one selected list. Places added from Discover always pass. */
export function listOk(sel: Record<string, boolean>, p: Pick<Place, 'lists' | 'source'>): boolean {
  if (!anyList(sel) || p.source === 'discover') return true;
  return (p.lists ?? []).some((l) => !!sel[listGroup(l)]);
}
