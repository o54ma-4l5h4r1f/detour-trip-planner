/**
 * Share link: a compact trip in the URL fragment `#t=<base64url(deflate-raw(JSON))>`.
 * The fragment never reaches any server; nothing is uploaded. Without CompressionStream the payload is
 * plain base64url JSON prefixed `j.` (the "." cannot occur in base64url, so the two formats never clash).
 * Decoding expands the compact form to a trip file and runs it through the same `importTrip` validation.
 */
import { CATEGORIES, type Place, type WeeklyHours } from '@detour/shared';
import type { ExportInput, ParsedTrip } from './tripFile';
import { importTrip, TripFileError, TRIP_VERSION } from './tripFile';

/** Longest link we hand out (browsers and chat apps cut far longer URLs). */
export const MAX_URL_CHARS = 60_000;
/** Decompressed size cap: a tiny payload must not be able to inflate to gigabytes. */
export const MAX_JSON_CHARS = 1_000_000;
export const SHARE_PREFIX = '#t=';

const b64url = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new TripFileError('invalid', 'The link is damaged.');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

const hasCompression = (): boolean => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, cap: number): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  // errors surface on the read side
  w.write(bytes as Uint8Array<ArrayBuffer>).catch(() => undefined);
  w.close().catch(() => undefined);
  const r = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      void r.cancel().catch(() => undefined);
      throw new TripFileError('too-large', 'The shared trip is too large.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// ───────────── compact form ─────────────

interface CPlace {
  n: string;
  a: number;
  o: number;
  c: number;
  m?: 1;
  v?: number;
  /** undefined = unknown, null = known without hours, else 7 days of flat [open, close, ...]. */
  h?: number[][] | null;
  k?: string;
  t?: string;
  r?: string;
  w?: string;
  p?: string[];
}
interface Compact {
  v: typeof TRIP_VERSION;
  s: { d: number; sd: string; lv: number; bb: number; wl: number; p: string; m: 0 | 1; tb: number | null; cur: string; tx: number[] };
  st: Array<{ n: string; a: number; o: number; f: number; p?: number }>;
  p: CPlace[];
  /** Days: [locked 0|1, ...place indexes]. */
  d: number[][];
  l: number[];
  w: Array<[number, number]>;
  e: 0 | 1;
}

const flatHours = (h: WeeklyHours): number[][] => h.map((day) => day.flatMap((i) => [i.open, i.close]));
const unflatHours = (h: number[][]): WeeklyHours =>
  h.map((day) => {
    const out: Array<{ open: number; close: number }> = [];
    for (let i = 0; i + 1 < day.length; i += 2) out.push({ open: day[i] as number, close: day[i + 1] as number });
    return out;
  }) as WeeklyHours;
const r5 = (n: number): number => Math.round(n * 1e5) / 1e5;

export type ShareInput = Pick<ExportInput, 'places' | 'stays' | 'settings' | 'assignments' | 'leftover' | 'dwellOverrides'>;

/** Only what is in the plan (days + "didn't fit"), with minimal fields. Null when there is no plan to share. */
export function toCompact(s: ShareInput): Compact | null {
  const order = [...s.assignments.flatMap((a) => a.placeIds), ...s.leftover];
  if (order.length === 0 || s.stays.length === 0) return null;
  const byId = new Map(s.places.map((p) => [p.id, p]));
  const idx = new Map<string, number>();
  const list: Place[] = [];
  for (const id of order) {
    const p = byId.get(id);
    if (p?.coords && !idx.has(id)) {
      idx.set(id, list.length);
      list.push(p);
    }
  }
  const t = s.settings.taxi;
  return {
    v: TRIP_VERSION,
    s: {
      d: s.settings.days, sd: s.settings.startDate, lv: s.settings.leaveTime, bb: s.settings.backBy, wl: s.settings.walkLimitMin,
      p: s.settings.pace, m: s.settings.mealBreaks ? 1 : 0, tb: s.settings.transportBudget, cur: s.settings.currency,
      tx: [t.base, t.perKm, t.perMin, t.minimum],
    },
    st: s.stays.map((x) => ({
      n: x.name, a: r5(x.coords.lat), o: r5(x.coords.lng), f: x.fromNight,
      ...(x.placeId && idx.has(x.placeId) ? { p: idx.get(x.placeId) as number } : {}),
    })),
    p: list.map((p) => {
      const c: CPlace = { n: p.name, a: r5(p.coords!.lat), o: r5(p.coords!.lng), c: CATEGORIES.indexOf(p.category) };
      if (p.mustSee) c.m = 1;
      if (p.visitMinutes !== undefined) c.v = p.visitMinutes;
      if (p.hours !== undefined) c.h = p.hours === null ? null : flatHours(p.hours);
      if (p.countryCode) c.k = p.countryCode;
      if (p.city) c.t = p.city;
      if (p.region) c.r = p.region;
      const site = (p as Place & { website?: string }).website;
      if (site) c.w = site;
      return c;
    }),
    d: s.assignments.map((a) => [a.locked ? 1 : 0, ...a.placeIds.flatMap((id) => (idx.has(id) ? [idx.get(id) as number] : []))]),
    l: s.leftover.flatMap((id) => (idx.has(id) ? [idx.get(id) as number] : [])),
    w: Object.entries(s.dwellOverrides).flatMap(([id, m]) => (idx.has(id) ? [[idx.get(id) as number, m] as [number, number]] : [])),
    e: 0,
  };
}

const slugId = (p: { a: number; o: number }, used: Set<string>): string => {
  let id = `ll:${p.a},${p.o}`;
  for (let n = 2; used.has(id); n++) id = `ll:${p.a},${p.o}#${n}`;
  used.add(id);
  return id;
};

/** Expand to the trip-file shape; `importTrip` then validates it exactly like a file from disk. */
function expand(c: unknown): unknown {
  const o = c as Partial<Compact> | null;
  if (!o || typeof o !== 'object' || o.v !== TRIP_VERSION || !Array.isArray(o.p) || !Array.isArray(o.st) || !Array.isArray(o.d) || !o.s) {
    throw new TripFileError('invalid', 'The link is damaged or was made by a different version of Detour.');
  }
  const used = new Set<string>();
  const ids: string[] = [];
  const places = o.p.map((p) => {
    const id = slugId(p, used);
    ids.push(id);
    const h = p.h === undefined ? {} : { hours: p.h === null ? null : Array.isArray(p.h) ? unflatHours(p.h) : p.h };
    return {
      id, name: p.n, coords: { lat: p.a, lng: p.o }, coordsSource: 'export',
      category: CATEGORIES[p.c] ?? 'other', categorySource: 'provider',
      ...(p.v !== undefined ? { visitMinutes: p.v } : {}), ...h,
      ...(p.k ? { countryCode: p.k } : {}), ...(p.t ? { city: p.t } : {}), ...(p.r ? { region: p.r } : {}), ...(p.w ? { website: p.w } : {}),
      source: 'import',
    };
  });
  const at = (n: unknown): string => ids[n as number] ?? '';
  const countries: Record<string, boolean> = {};
  const cities: Record<string, boolean> = {};
  for (const p of o.p) {
    countries[p.k ?? '??'] = true;
    cities[`${p.k ?? '??'}|${p.t ?? 'Elsewhere'}`] = true;
  }
  const enrich: Record<string, { details?: string; city?: string }> = {};
  o.p.forEach((p, i) => {
    const e: { details?: string; city?: string } = {};
    if (p.h !== undefined) e.details = 'done';
    if (p.t && !/^Area \d+$/.test(p.t) && p.t !== 'Elsewhere') e.city = 'done';
    if (Object.keys(e).length > 0) enrich[ids[i] as string] = e;
  });
  const s = o.s;
  return {
    version: TRIP_VERSION,
    app: 'detour',
    exportedAt: new Date(0).toISOString(),
    places,
    unresolved: [],
    selection: { countries, cities, cats: {} },
    stays: o.st.map((x, i) => ({ id: `stay-${i + 1}`, name: x.n, coords: { lat: x.a, lng: x.o }, fromNight: x.f, ...(x.p !== undefined && ids[x.p] ? { placeId: at(x.p) } : {}) })),
    settings: {
      days: s.d, startDate: s.sd, leaveTime: s.lv, backBy: s.bb, walkLimitMin: s.wl, pace: s.p, mealBreaks: s.m === 1,
      transportBudget: s.tb, currency: s.cur,
      taxi: { base: s.tx?.[0], perKm: s.tx?.[1], perMin: s.tx?.[2], minimum: s.tx?.[3] },
    },
    assignments: o.d.map((d) => ({ locked: d[0] === 1, placeIds: d.slice(1).map(at) })),
    leftover: (o.l ?? []).map(at),
    dwellOverrides: Object.fromEntries((o.w ?? []).map(([i, m]) => [at(i), m])),
    mustSee: o.p.flatMap((p, i) => (p.m ? [ids[i] as string] : [])),
    categoryOverrides: {},
    enrich,
    stayCandidates: [],
    manualEdits: o.e === 1,
    importStats: null,
  };
}

// ───────────── encode / decode ─────────────

export interface EncodedShare {
  /** `#t=...` */
  fragment: string;
  /** Characters of the full link (origin + path + fragment). */
  urlChars: number;
  compressed: boolean;
}

/** Null when there is nothing to share. */
export async function encodeShare(s: ShareInput, base = ''): Promise<EncodedShare | null> {
  const c = toCompact(s);
  if (!c) return null;
  const json = new TextEncoder().encode(JSON.stringify(c));
  let payload: string;
  let compressed = false;
  if (hasCompression()) {
    payload = b64url(await pipe(json, new CompressionStream('deflate-raw'), MAX_JSON_CHARS * 2));
    compressed = true;
  } else payload = `j.${b64url(json)}`;
  const fragment = `${SHARE_PREFIX}${payload}`;
  return { fragment, urlChars: base.length + fragment.length, compressed };
}

/** The `t` parameter of a location hash (`#t=...`), or null. */
export function shareFragmentOf(hash: string): string | null {
  return hash.startsWith(SHARE_PREFIX) && hash.length > SHARE_PREFIX.length ? hash.slice(SHARE_PREFIX.length) : null;
}

/** Decode + validate. Throws `TripFileError`; never executes or links anything from the content. */
export async function decodeShare(payload: string): Promise<ParsedTrip> {
  if (payload.length > MAX_URL_CHARS * 2) throw new TripFileError('too-large', 'The link is too long to be a Detour trip.');
  let text: string;
  try {
    if (payload.startsWith('j.')) {
      const bytes = unb64url(payload.slice(2));
      if (bytes.length > MAX_JSON_CHARS) throw new TripFileError('too-large', 'The shared trip is too large.');
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } else {
      if (!hasCompression()) throw new TripFileError('invalid', 'This browser cannot open compressed links. Ask for a trip file instead.');
      const raw = await pipe(unb64url(payload), new DecompressionStream('deflate-raw'), MAX_JSON_CHARS);
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
    }
  } catch (e) {
    if (e instanceof TripFileError) throw e;
    throw new TripFileError('invalid', 'The link is damaged: it could not be read.');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new TripFileError('invalid', 'The link is damaged: it could not be read.');
  }
  try {
    return importTrip(expand(json));
  } catch (e) {
    if (e instanceof TripFileError) throw e;
    throw new TripFileError('invalid', 'The link is damaged: it could not be read.'); // hostile shapes (null items, ...)
  }
}
