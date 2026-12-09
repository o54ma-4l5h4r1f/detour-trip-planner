/**
 * Trip file: everything needed to restore a session exactly, as one JSON document the user keeps.
 * Nothing is ever uploaded. `importTrip` is the single validation path for files AND share links:
 * it builds fresh objects from a whitelist (never trusts shapes, ids or URLs), rebuilds outbound links
 * with `mapsUrlFor` and drops every non-http(s) URL.
 */
import {
  CATEGORIES,
  mapsUrlFor,
  type Category,
  type DayAssignment,
  type HoursInterval,
  type Place,
  type Settings,
  type Stay,
  type WeeklyHours,
} from '@detour/shared';
import type { PersistedState, TripSnapshot } from '../state/store';
import type { ImportStats } from './importer';
import { cleanListName, cleanNote, MAX_LISTS_PER_PLACE, MAX_LIST_NAME, MAX_NOTE } from './lists';
import { safeHttpUrl, safePhoto, stripGoogle, type EnrichEntry, type EnrichMap } from './enrichMerge';

export const TRIP_VERSION = 1;
export const MAX_FILE_BYTES = 30_000_000;

const LIMITS = {
  places: 20_000,
  unresolved: 5_000,
  stays: 10,
  days: 10,
  idsPerDay: 500,
  leftover: 20_000,
  cities: 20_000,
  countries: 300,
  name: 200,
  address: 300,
  label: 120,
  id: 200,
  photos: 10,
} as const;

export type TripFileErrorCode = 'not-json' | 'not-trip' | 'version' | 'invalid' | 'too-large';

/** Typed error for the UI: `message` is safe to show to the user. */
export class TripFileError extends Error {
  constructor(
    public code: TripFileErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'TripFileError';
  }
}

export interface TripFile {
  version: typeof TRIP_VERSION;
  app: 'detour';
  exportedAt: string;
  places: Array<Omit<Place, 'mustSee'>>;
  unresolved: Array<Omit<Place, 'mustSee'>>;
  selection: { countries: Record<string, boolean>; cities: Record<string, boolean>; cats: Partial<Record<Category, boolean>>; lists?: Record<string, boolean> };
  stays: Stay[];
  settings: Settings;
  assignments: DayAssignment[];
  leftover: string[];
  dwellOverrides: Record<string, number>;
  /** Place ids marked must-see. */
  mustSee: string[];
  /** Place ids whose type the user chose by hand (kept over any provider data). */
  categoryOverrides: Record<string, Category>;
  enrich: EnrichMap;
  stayCandidates: Array<{ placeId: string; name: string; coords: { lat: number; lng: number } }>;
  manualEdits: boolean;
  importStats: ImportStats | null;
}

/** The slice of the store a trip file needs (caches and transient UI are not part of it). */
export type ExportInput = Pick<
  PersistedState,
  | 'places' | 'unresolved' | 'countries' | 'cities' | 'cats' | 'stays' | 'settings' | 'assignments' | 'leftover'
  | 'dwellOverrides' | 'enrich' | 'stayCandidates' | 'manualEdits' | 'importStats'
> & { lists?: Record<string, boolean> };

const dropMustSee = (p: Place): Omit<Place, 'mustSee'> => {
  const { mustSee: _m, ...rest } = p;
  return rest;
};

export function exportTrip(s: ExportInput, now: Date = new Date()): TripFile {
  const all = [...s.places, ...s.unresolved];
  const overrides: Record<string, Category> = {};
  for (const p of all) if (p.categorySource === 'manual') overrides[p.id] = p.category;
  const enrich: EnrichMap = {};
  // Google content (rating, price, hours that came from Google) is session-only: never written to a file, a link or storage
  const fromGoogle = new Set(all.filter((p) => p.hoursSource === 'google').map((p) => p.id));
  for (const [id, e] of Object.entries(s.enrich)) {
    const clean: EnrichEntry = {};
    for (const k of ['details', 'city', 'resolved'] as const) if (e[k] && e[k] !== 'pending' && !(k === 'details' && fromGoogle.has(id))) clean[k] = e[k];
    if (Object.keys(clean).length > 0) enrich[id] = clean;
  }
  return {
    version: TRIP_VERSION,
    app: 'detour',
    exportedAt: now.toISOString(),
    places: s.places.map((p) => dropMustSee(stripGoogle(p))),
    unresolved: s.unresolved.map((p) => dropMustSee(stripGoogle(p))),
    selection: { countries: s.countries, cities: s.cities, cats: s.cats, lists: s.lists ?? {} },
    stays: s.stays,
    settings: s.settings,
    assignments: s.assignments,
    leftover: s.leftover,
    dwellOverrides: s.dwellOverrides,
    mustSee: all.filter((p) => p.mustSee).map((p) => p.id),
    categoryOverrides: overrides,
    enrich,
    stayCandidates: s.stayCandidates,
    manualEdits: s.manualEdits,
    importStats: s.importStats,
  };
}

// ───────────── file name / download ─────────────

const slug = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

/** `detour-<city>-<start date>.json`: the city most trip places are in. */
export function tripFileName(s: Pick<ExportInput, 'places' | 'assignments' | 'leftover' | 'settings'>): string {
  const planned = new Set([...s.assignments.flatMap((a) => a.placeIds), ...s.leftover]);
  const count = new Map<string, number>();
  for (const p of s.places) if (p.city && (planned.size === 0 || planned.has(p.id))) count.set(p.city, (count.get(p.city) ?? 0) + 1);
  const city = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
  const date = /^\d{4}-\d{2}-\d{2}$/.test(s.settings.startDate) ? s.settings.startDate : 'trip';
  return `detour-${slug(city) || 'trip'}-${date}.json`;
}

/** Blob + `<a download>`: the file is created in the browser and never leaves it. */
export function downloadTrip(file: TripFile, name: string): void {
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ───────────── validation ─────────────

const bad = (what: string): never => {
  throw new TripFileError('invalid', `The trip file is damaged or not a Detour trip (${what}).`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f]/;

function str(v: unknown, what: string, max: number, opts: { empty?: boolean } = {}): string {
  if (typeof v !== 'string' || v.length > max || (!opts.empty && v.trim() === '')) bad(what);
  return v as string;
}
const optStr = (v: unknown, what: string, max: number): string | undefined =>
  v === undefined || v === null ? undefined : str(v, what, max, { empty: true }) || undefined;
function num(v: unknown, what: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(what);
  return v as number;
}
function int(v: unknown, what: string, min: number, max: number): number {
  const n = num(v, what, min, max);
  if (!Number.isInteger(n)) bad(what);
  return n;
}
function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') bad(what);
  return v as boolean;
}
function arr(v: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) bad(what);
  return v as unknown[];
}
function oneOf<T extends string>(v: unknown, set: readonly T[], what: string): T {
  if (typeof v !== 'string' || !(set as readonly string[]).includes(v)) bad(what);
  return v as T;
}
function id(v: unknown, what: string): string {
  const s = str(v, what, LIMITS.id);
  if (CTRL.test(s) || FORBIDDEN_KEYS.has(s)) bad(what);
  return s;
}
const latlng = (v: unknown, what: string): { lat: number; lng: number } => {
  if (!isObj(v)) return bad(what);
  return { lat: num(v.lat, what, -90, 90), lng: num(v.lng, what, -180, 180) };
};

function hoursOf(v: unknown): WeeklyHours {
  const days = arr(v, 'hours', 7);
  if (days.length !== 7) bad('hours');
  return days.map((d) =>
    arr(d, 'hours', 8).map((iv): HoursInterval => {
      if (!isObj(iv)) return bad('hours');
      const open = num(iv.open, 'hours', 0, 1440);
      const close = num(iv.close, 'hours', 0, 2880);
      return { open, close };
    }),
  ) as WeeklyHours;
}

const CC = /^[A-Z]{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function placeOf(v: unknown, mapped: boolean): Place {
  if (!isObj(v)) return bad('place');
  const name = str(v.name, 'place name', LIMITS.name).trim();
  const coords = v.coords === null || v.coords === undefined ? null : latlng(v.coords, 'place coordinates');
  if (mapped && !coords) bad('place without coordinates');
  const cid = v.cid === undefined ? undefined : /^\d{1,25}$/.test(String(v.cid)) && typeof v.cid === 'string' ? v.cid : (bad('cid') as never);
  const p: Place = {
    id: id(v.id, 'place id'),
    name,
    coords: mapped ? coords : null,
    coordsSource: mapped ? oneOf(v.coordsSource, ['export', 'url', 'lookup', 'none'], 'coordinate source') : 'none',
    mapsUrl: '',
    category: oneOf(v.category, CATEGORIES, 'type'),
    categorySource: v.categorySource === undefined ? 'guess' : oneOf(v.categorySource, ['guess', 'provider', 'manual'], 'type source'),
    mustSee: false,
    source: v.source === undefined ? 'import' : oneOf(v.source, ['import', 'discover'], 'source'),
  };
  const address = optStr(v.address, 'address', LIMITS.address);
  if (address) p.address = address;
  if (v.countryCode !== undefined) {
    if (typeof v.countryCode !== 'string' || !CC.test(v.countryCode)) bad('country');
    p.countryCode = v.countryCode as string;
  }
  const city = optStr(v.city, 'city', LIMITS.label);
  if (city) p.city = city;
  const region = optStr(v.region, 'region', LIMITS.label);
  if (region) p.region = region;
  if (cid) p.cid = cid;
  const ftid = optStr(v.ftid, 'id', LIMITS.id);
  if (ftid) p.ftid = ftid;
  const gp = optStr(v.googlePlaceId, 'id', LIMITS.id);
  if (gp) p.googlePlaceId = gp;
  if (typeof v.savedAt === 'string' && v.savedAt.length <= 40 && !Number.isNaN(Date.parse(v.savedAt))) p.savedAt = v.savedAt;
  if (v.hours !== undefined) p.hours = v.hours === null ? null : hoursOf(v.hours);
  if (v.visitMinutes !== undefined) p.visitMinutes = num(v.visitMinutes, 'visit minutes', 0, 1440);
  if (v.rating !== undefined) p.rating = num(v.rating, 'rating', 0, 5);
  if (v.ratingCount !== undefined) p.ratingCount = int(v.ratingCount, 'rating count', 0, 1e9);
  if (v.priceLevel !== undefined) p.priceLevel = int(v.priceLevel, 'price level', 0, 4);
  if (v.photos !== undefined) {
    const photos = arr(v.photos, 'photos', LIMITS.photos).map(safePhoto).filter((x): x is string => !!x);
    if (photos.length > 0) p.photos = photos;
  }
  const site = safeHttpUrl(v.website);
  if (site) p.website = site;
  // Google Maps lists and the user's note: untrusted text, length-limited, control characters removed
  if (v.lists !== undefined) {
    const lists = arr(v.lists, 'lists', MAX_LISTS_PER_PLACE)
      .map((x) => (typeof x === 'string' && x.length <= MAX_LIST_NAME * 2 && !FORBIDDEN_KEYS.has(x) ? cleanListName(x) : bad('lists')))
      .filter(Boolean);
    if (lists.length > 0) p.lists = [...new Set(lists)];
  }
  if (v.note !== undefined && v.note !== null) {
    const note = cleanNote(str(v.note, 'note', MAX_NOTE * 2, { empty: true }));
    if (note) p.note = note;
  }
  // outbound link: always rebuilt, never read from the file
  p.mapsUrl = mapsUrlFor({ ...(p.cid ? { cid: p.cid } : {}), coords: p.coords, name: p.name });
  return p;
}

function settingsOf(v: unknown): Settings {
  if (!isObj(v)) return bad('settings');
  if (typeof v.startDate !== 'string' || !DATE.test(v.startDate) || Number.isNaN(Date.parse(v.startDate))) bad('start date');
  if (typeof v.currency !== 'string' || !/^[A-Z]{3}$/.test(v.currency)) bad('currency');
  const t = isObj(v.taxi) ? v.taxi : (bad('taxi') as never);
  return {
    days: int(v.days, 'days', 1, LIMITS.days),
    startDate: v.startDate as string,
    leaveTime: num(v.leaveTime, 'leave time', 0, 2880),
    backBy: num(v.backBy, 'back-by time', 0, 2880),
    walkLimitMin: num(v.walkLimitMin, 'walking limit', 0, 600),
    pace: oneOf(v.pace, ['relaxed', 'balanced', 'packed'], 'pace'),
    mealBreaks: bool(v.mealBreaks, 'meal breaks'),
    transportBudget: v.transportBudget === null ? null : num(v.transportBudget, 'budget', 0, 1e9),
    currency: v.currency as string,
    taxi: {
      base: num(t.base, 'taxi', 0, 1e6),
      perKm: num(t.perKm, 'taxi', 0, 1e6),
      perMin: num(t.perMin, 'taxi', 0, 1e6),
      minimum: num(t.minimum, 'taxi', 0, 1e6),
    },
  };
}

const STATUS = ['done', 'none', 'error'] as const;

export type ParsedTrip = TripSnapshot;

/**
 * Validate and rebuild a trip from parsed JSON (or its text). Throws `TripFileError`; anything it returns
 * is safe to put in the store.
 */
export function importTrip(input: unknown): ParsedTrip {
  let j = input;
  if (typeof input === 'string') {
    if (input.length > MAX_FILE_BYTES) throw new TripFileError('too-large', 'That file is too large to be a trip.');
    try {
      j = JSON.parse(input);
    } catch {
      throw new TripFileError('not-json', 'That file is not valid JSON.');
    }
  }
  if (!isObj(j) || j.app !== 'detour') throw new TripFileError('not-trip', 'This is not a Detour trip file.');
  if (j.version !== TRIP_VERSION) {
    throw new TripFileError('version', 'This trip was saved by a different version of Detour and cannot be opened here.');
  }

  const places = arr(j.places, 'places', LIMITS.places).map((p) => placeOf(p, true));
  const unresolved = arr(j.unresolved ?? [], 'places', LIMITS.unresolved).map((p) => placeOf(p, false));
  const ids = new Set<string>();
  for (const p of [...places, ...unresolved]) {
    if (ids.has(p.id)) bad('duplicate place');
    ids.add(p.id);
  }
  const mapped = new Set(places.map((p) => p.id));

  const mustSee = new Set(arr(j.mustSee ?? [], 'must-sees', LIMITS.places).map((x) => id(x, 'must-see')));
  const overrides = isObj(j.categoryOverrides) ? j.categoryOverrides : {};
  const finished = (list: Place[]): Place[] =>
    list.map((p) => {
      const o = Object.hasOwn(overrides, p.id) ? oneOf(overrides[p.id], CATEGORIES, 'type') : undefined;
      const next = { ...p, mustSee: mustSee.has(p.id) };
      return o ? { ...next, category: o, categorySource: 'manual' as const } : next;
    });
  for (const m of mustSee) if (!ids.has(m)) bad('must-see place');

  const sel = isObj(j.selection) ? j.selection : (bad('selection') as never);
  const countries: Record<string, boolean> = {};
  const cc = isObj(sel.countries) ? sel.countries : (bad('selection') as never);
  if (Object.keys(cc).length > LIMITS.countries) bad('selection');
  for (const [k, v] of Object.entries(cc)) {
    if (!/^[A-Z?]{2}$/.test(k)) bad('selection');
    countries[k] = bool(v, 'selection');
  }
  const cities: Record<string, boolean> = {};
  const ci = isObj(sel.cities) ? sel.cities : (bad('selection') as never);
  if (Object.keys(ci).length > LIMITS.cities) bad('selection');
  for (const [k, v] of Object.entries(ci)) {
    if (k.length > LIMITS.label + 4 || FORBIDDEN_KEYS.has(k) || !/^[A-Z?]{2}\|/.test(k)) bad('selection');
    cities[k] = bool(v, 'selection');
  }
  const cats: Partial<Record<Category, boolean>> = {};
  for (const [k, v] of Object.entries(isObj(sel.cats) ? sel.cats : {})) cats[oneOf(k, CATEGORIES, 'type filter')] = bool(v, 'type filter');

  const lists: Record<string, boolean> = {};
  if (sel.lists !== undefined) {
    const li = isObj(sel.lists) ? sel.lists : (bad('selection') as never);
    if (Object.keys(li).length > 500) bad('selection');
    for (const [k, v] of Object.entries(li)) {
      if (k.length > MAX_LIST_NAME || FORBIDDEN_KEYS.has(k)) bad('selection');
      lists[cleanListName(k)] = bool(v, 'selection');
    }
  }

  const settings = settingsOf(j.settings);

  const stays: Stay[] = arr(j.stays, 'stays', LIMITS.stays).map((x) => {
    if (!isObj(x)) return bad('stay');
    const placeId = x.placeId === undefined ? undefined : id(x.placeId, 'stay place');
    const stay: Stay = {
      id: id(x.id, 'stay id'),
      name: str(x.name, 'stay name', LIMITS.name),
      coords: latlng(x.coords, 'stay coordinates'),
      fromNight: int(x.fromNight, 'stay night', 0, LIMITS.days),
    };
    if (placeId && mapped.has(placeId)) stay.placeId = placeId;
    return stay;
  });
  if (new Set(stays.map((s) => s.id)).size !== stays.length || new Set(stays.map((s) => s.fromNight)).size !== stays.length) bad('stays');
  if (stays.length > 0 && !stays.some((s) => s.fromNight === 0)) bad('stays');

  const seen = new Set<string>();
  const planned = (x: unknown, what: string): string => {
    const pid = id(x, what);
    if (!mapped.has(pid) || seen.has(pid)) bad(what);
    seen.add(pid);
    return pid;
  };
  const assignments: DayAssignment[] = arr(j.assignments, 'days', LIMITS.days).map((a) => {
    if (!isObj(a)) return bad('day');
    return { placeIds: arr(a.placeIds, 'day', LIMITS.idsPerDay).map((x) => planned(x, 'day')), locked: bool(a.locked, 'day lock') };
  });
  const leftover = arr(j.leftover, 'leftover', LIMITS.leftover).map((x) => planned(x, 'leftover'));

  const dwellOverrides: Record<string, number> = {};
  for (const [k, v] of Object.entries(isObj(j.dwellOverrides) ? j.dwellOverrides : {})) {
    if (!mapped.has(k) || FORBIDDEN_KEYS.has(k)) bad('visit length');
    dwellOverrides[k] = num(v, 'visit length', 1, 1440);
  }

  const enrich: EnrichMap = {};
  for (const [k, e] of Object.entries(isObj(j.enrich) ? j.enrich : {})) {
    if (!ids.has(k) || FORBIDDEN_KEYS.has(k) || !isObj(e)) continue;
    const entry: EnrichEntry = {};
    for (const t of ['details', 'city', 'resolved'] as const) {
      const sv = e[t];
      if (typeof sv === 'string' && (STATUS as readonly string[]).includes(sv)) entry[t] = sv as (typeof STATUS)[number];
    }
    if (Object.keys(entry).length > 0) enrich[k] = entry;
  }

  const stayCandidates = arr(j.stayCandidates ?? [], 'stay candidates', 200).flatMap((x) => {
    if (!isObj(x) || typeof x.placeId !== 'string' || !mapped.has(x.placeId)) return [];
    return [{ placeId: x.placeId, name: str(x.name, 'stay candidate', LIMITS.name), coords: latlng(x.coords, 'stay candidate') }];
  });

  let importStats: ImportStats | null = null;
  if (isObj(j.importStats)) {
    const n = (k: string): number => int(j.importStats && (j.importStats as Record<string, unknown>)[k], 'import statistics', 0, 1e9);
    importStats = {
      total: n('total'), withCoords: n('withCoords'), recoveredFromUrl: n('recoveredFromUrl'), unresolved: n('unresolved'),
      duplicatesRemoved: n('duplicatesRemoved'), missingCountry: n('missingCountry'), skipped: n('skipped'),
    };
  }

  return {
    places: finished(places),
    unresolved: finished(unresolved),
    importStats,
    countries,
    cities,
    cats,
    lists,
    stayCandidates,
    enrich,
    stays,
    settings,
    assignments,
    leftover,
    dwellOverrides,
    manualEdits: j.manualEdits === undefined ? false : bool(j.manualEdits, 'manual edits flag'),
  };
}

/** Is this parsed JSON a Detour trip (as opposed to a Google Takeout file)? */
export const looksLikeTrip = (j: unknown): boolean => isObj(j) && j.app === 'detour';

/** "N places · D days in <city>": for the confirm card. */
export function tripSummary(t: Pick<ParsedTrip, 'places' | 'settings' | 'assignments' | 'leftover'>): { places: number; days: number; city: string } {
  const planned = new Set([...t.assignments.flatMap((a) => a.placeIds), ...t.leftover]);
  const base = planned.size > 0 ? t.places.filter((p) => planned.has(p.id)) : t.places;
  const count = new Map<string, number>();
  for (const p of base) if (p.city) count.set(p.city, (count.get(p.city) ?? 0) + 1);
  const city = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
  return { places: base.length, days: t.settings.days, city };
}
