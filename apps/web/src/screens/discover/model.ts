import { CATEGORY_LABEL, fmtTime, haversineM, type LatLng, type Place, type WeeklyHours } from '@detour/shared';
import { foldText, isGooglePhotoName, MATCH_MIN_NAME, nameSimilarity, opensAfter21, significantTokens, type PlaceDetails, type PlacesCapabilities, type SourceStatus } from '@detour/providers';
import { normalize, matchesQuery } from '../../lib/search';
import { estimateLeg, type LegSource } from './legs';
import type { DiscoverFilters, SortKey } from './filters';

/** A cleaned nearby result. */
export interface Cand {
  d: PlaceDetails;
  coords: LatLng;
}

/** A candidate relative to the stay and to what is already saved. */
export interface Row extends Cand {
  /** Provider id (`wd:Q12506` for anything with a Wikidata id, else `osm:node/123`). */
  id: string;
  distM: number;
  /** The saved or added place this result duplicates (same id, or a matching name close by: see samePlace). */
  saved: Place | null;
}

// ───────────── fetch radius ─────────────

/** Radii (km) a nearby query is made for; the slider is filtered client-side within the bucket. */
export const RADIUS_BUCKETS = [2, 5, 10] as const;
/** The OSM provider caps queries at 10 km. */
export const MAX_QUERY_KM = 10;
export const radiusBucket = (km: number): number => RADIUS_BUCKETS.find((b) => km <= b) ?? MAX_QUERY_KM;

// ───────────── junk and duplicates ─────────────

/** Trees, survey points, benches and other unnamed or uncategorised clutter. */
export function isJunk(d: PlaceDetails): boolean {
  if (!d.name || !d.name.trim()) return true;
  if (!d.coords || !Number.isFinite(d.coords.lat) || !Number.isFinite(d.coords.lng)) return true;
  return d.category === 'other' && (d.popularity ?? 0) < 20;
}

/** Junk removed, results without coordinates dropped, same id listed once. */
export function cleanCandidates(raw: readonly PlaceDetails[]): Cand[] {
  const seen = new Set<string>();
  const out: Cand[] = [];
  for (const d of raw) {
    if (isJunk(d) || !d.coords || seen.has(d.placeId)) continue;
    seen.add(d.placeId);
    out.push({ d, coords: d.coords });
  }
  return out;
}

export const SAME_PLACE_M = 80;
/** Within this distance a weaker name similarity is enough. */
export const CLOSE_PLACE_M = 25;
/** Similarity that is enough on its own when the pins are almost on top of each other. */
export const CLOSE_MIN_SIMILARITY = 0.4;

/**
 * Is a candidate the same place as a saved one? Within 80 m AND (equal normalised names, or one name's significant
 * tokens contained in the other's, or a confident similarity); within 25 m a weaker similarity suffices.
 */
export function samePlace(aName: string, a: LatLng, bName: string, b: LatLng): boolean {
  const d = haversineM(a, b);
  if (d > SAME_PLACE_M) return false;
  if (foldText(aName) === foldText(bName) || normalize(aName) === normalize(bName)) return true;
  const ta = significantTokens(aName);
  const tb = significantTokens(bName);
  if (ta.length === 0 || tb.length === 0) return false; // only category-like words ("Mosque") are no evidence
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (small.every((t) => big.includes(t))) return true;
  // each side has a distinctive word the other lacks ("Blue Mosque" / "Red Mosque", "Cafe Aroma" / "Cafe Luna"): different places
  const lacks = (x: readonly string[], y: readonly string[]) => x.some((t) => !y.some((u) => u === t || nameSimilarity(t, u) >= 0.6));
  if (lacks(ta, tb) && lacks(tb, ta)) return false;
  const sim = nameSimilarity(aName, bName);
  return sim >= MATCH_MIN_NAME || (d <= CLOSE_PLACE_M && sim >= CLOSE_MIN_SIMILARITY);
}

/** Distance from the stay and the saved place each result duplicates (same id, or the same place by name and distance). */
export function annotate(cands: readonly Cand[], saved: readonly Place[], center: LatLng): Row[] {
  const byId = new Map(saved.map((p) => [p.id, p]));
  const located = saved.filter((p) => p.coords && p.name.trim());
  return cands.map((c) => {
    const hit =
      byId.get(c.d.placeId) ?? located.find((p) => haversineM(p.coords!, c.coords) <= SAME_PLACE_M && samePlace(p.name, p.coords!, c.d.name, c.coords)) ?? null;
    return { ...c, id: c.d.placeId, distM: haversineM(center, c.coords), saved: hit };
  });
}

// ───────────── popularity ─────────────

export type Band = 'Landmark' | 'Well known' | 'Notable';
/** Words for the 0..100 notability score; low scores say nothing. */
export function popularityBand(pop: number | undefined): Band | null {
  const p = pop ?? 0;
  return p >= 60 ? 'Landmark' : p >= 40 ? 'Well known' : p >= 20 ? 'Notable' : null;
}
/** 1..3 dots for the map pill (0 = none). */
export const bandDots = (pop: number | undefined): 0 | 1 | 2 | 3 => {
  const b = popularityBand(pop);
  return b === 'Landmark' ? 3 : b === 'Well known' ? 2 : b === 'Notable' ? 1 : 0;
};

export const POPULARITY_NOTE = 'Based on public notability (Wikipedia, Wikidata, tourism tags) — not a star rating';

// ───────────── sort and filter ─────────────

export const sortOptions = (caps: PlacesCapabilities): Array<[SortKey, string]> =>
  caps.ratings
    ? [['best', 'Best match'], ['rating', 'Rating'], ['reviews', 'Most rated'], ['near', 'Nearest']]
    : [['best', 'Best match'], ['popularity', 'Popularity'], ['near', 'Nearest'], ['name', 'A–Z']];

/** A stored sort the provider cannot do falls back to the best match. */
export const effectiveSort = (caps: PlacesCapabilities, s: SortKey): SortKey => (sortOptions(caps).some(([k]) => k === s) ? s : 'best');

export interface ViewCtx {
  caps: PlacesCapabilities;
  /** The first stay. */
  center: LatLng;
  /** Saved places of the trip scope (for "≤ 10 min walk from a saved place"). */
  scope: readonly Place[];
}

const bestScore = (r: Row, caps: PlacesCapabilities): number => {
  const km = r.distM / 1000;
  if (caps.ratings && r.d.rating) return r.d.rating * Math.log10((r.d.ratingCount ?? 0) + 10) - km * 0.25;
  return (r.d.popularity ?? 0) - km * 4;
};

export function sortRows(rows: Row[], sort: SortKey, caps: PlacesCapabilities): Row[] {
  const by: Record<SortKey, (a: Row, b: Row) => number> = {
    best: (a, b) => bestScore(b, caps) - bestScore(a, caps),
    rating: (a, b) => (b.d.rating ?? 0) - (a.d.rating ?? 0),
    reviews: (a, b) => (b.d.ratingCount ?? 0) - (a.d.ratingCount ?? 0),
    popularity: (a, b) => (b.d.popularity ?? 0) - (a.d.popularity ?? 0) || a.distM - b.distM,
    near: (a, b) => a.distM - b.distM,
    name: (a, b) => a.d.name.localeCompare(b.d.name),
  };
  return rows.sort((a, b) => by[sort](a, b) || a.distM - b.distM || a.id.localeCompare(b.id));
}

/** Straight-line walking minutes under which a saved place counts as close. */
export const NEAR_WALK_MIN = 10;

export function applyFilters(rows: readonly Row[], f: DiscoverFilters, ctx: ViewCtx, leg: LegSource = estimateLeg): Row[] {
  const { caps } = ctx;
  const anyT = Object.values(f.types).some(Boolean);
  const anyP = Object.values(f.price).some(Boolean);
  const km = f.dist * 1000;
  const near = f.near ? ctx.scope.filter((p) => p.coords) : [];
  const out = rows.filter((r) => {
    if (r.distM > km) return false;
    if (anyT && !f.types[r.d.category]) return false;
    if (caps.ratings) {
      if ((r.d.rating ?? 0) < f.minR) return false;
      if ((r.d.ratingCount ?? 0) < f.minN) return false;
    } else if ((r.d.popularity ?? 0) < f.minPop) return false;
    if (caps.price && anyP && r.d.priceLevel !== null && !f.price[String(r.d.priceLevel)]) return false;
    if (f.late && !opensAfter21(r.d.hours)) return false;
    if (f.indoor && !r.d.indoor) return false;
    if (f.hideAdded && r.saved) return false;
    if (f.near && !near.some((p) => p.id !== r.id && leg(p.coords!, r.coords).walkSec / 60 <= NEAR_WALK_MIN)) return false;
    if (f.q.trim() && !matchesQuery(`${r.d.name} ${CATEGORY_LABEL[r.d.category]} ${r.d.address}`, f.q)) return false;
    return true;
  });
  return sortRows(out, effectiveSort(caps, f.sort), caps);
}

// ───────────── adding ─────────────

export interface StayContext {
  city?: string;
  countryCode?: string;
}

/** City and country of the stay: its saved place, else the nearest saved place. */
export function stayContext(stay: { id: string; coords: LatLng; placeId?: string }, places: readonly Place[]): StayContext {
  let from = stay.placeId ? places.find((p) => p.id === stay.placeId) : undefined;
  if (!from) {
    let bd = Infinity;
    for (const p of places) {
      if (!p.coords) continue;
      const d = haversineM(stay.coords, p.coords);
      if (d < bd) {
        bd = d;
        from = p;
      }
    }
  }
  return { ...(from?.city ? { city: from.city } : {}), ...(from?.countryCode ? { countryCode: from.countryCode } : {}) };
}

/** The Place a result becomes when added: id `osm:<type>/<id>`, source "discover", provider category. */
export function placeFromCandidate(d: PlaceDetails, stay: StayContext): Place {
  if (!d.coords) throw new Error('candidate without coordinates');
  const cc = d.countryCode ?? stay.countryCode;
  const place: Place = {
    id: d.placeId,
    name: d.name,
    coords: d.coords,
    coordsSource: 'lookup',
    mapsUrl: d.mapsUrl,
    category: d.category,
    categorySource: 'provider',
    mustSee: false,
    source: 'discover',
    hours: d.hours,
    visitMinutes: d.visitMinutes,
    photos: d.photos.filter((x) => !isGooglePhotoName(x)),
  };
  if (d.source === 'google' && d.hours) place.hoursSource = 'google';
  if (d.address) place.address = d.address;
  if (cc) place.countryCode = cc;
  if (stay.city) place.city = stay.city;
  if (d.rating !== null) place.rating = d.rating;
  if (d.ratingCount !== null) place.ratingCount = d.ratingCount;
  if (d.priceLevel !== null) place.priceLevel = d.priceLevel;
  return place;
}

// ───────────── hours ─────────────

/** Weekday (0 = Sunday) of an ISO date (`2027-03-12`), else of today. */
export function weekdayOf(date: string | undefined, today: Date = new Date()): number {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})/.exec(date) : null;
  if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)).getUTCDay();
  return today.getDay();
}

/** "Open 09:00–17:00" / "Always open" / "Closed" / "Hours unknown". */
export function hoursTag(hours: WeeklyHours | null | undefined, weekday: number): string {
  if (!hours) return 'Hours unknown';
  const day = hours[weekday] ?? [];
  if (day.length === 0) return 'Closed';
  if (day.some((i) => i.close - i.open >= 1440)) return 'Always open';
  return `Open ${day.map((i) => `${fmtTime(i.open)}–${fmtTime(i.close % 1440)}`).join(', ')}`;
}

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** Hours table rows, Monday first. */
export function hoursTable(hours: WeeklyHours): Array<{ day: string; text: string; weekday: number }> {
  return [1, 2, 3, 4, 5, 6, 0].map((w) => ({ day: WEEKDAYS[w]!, weekday: w, text: hoursTag(hours, w).replace(/^Open /, '') }));
}

// ───────────── honest source line ─────────────

type Group = 'wikipedia' | 'wikidata' | 'osm';
const GROUP_LABEL: Record<Group, string> = { wikipedia: 'Wikipedia', wikidata: 'Wikidata', osm: 'OpenStreetMap' };
const GROUP_ORDER: readonly Group[] = ['wikipedia', 'wikidata', 'osm'];

interface GroupState {
  group: Group;
  state: SourceStatus['state'];
  count: number;
  partial: boolean;
}

/**
 * Nominatim and Overpass are both "OpenStreetMap" to a reader. Overpass is a bonus source: it adds to the count but
 * never decides the state (pending, failed or partial), so a dead mirror is invisible.
 */
export function groupSources(sources: readonly SourceStatus[]): GroupState[] {
  return GROUP_ORDER.flatMap((group): GroupState[] => {
    const ms = sources.filter((s) => (group === 'osm' ? s.id === 'nominatim' || s.id === 'overpass' : s.id === group));
    if (ms.length === 0) return [];
    const core = ms.filter((s) => !s.bonus && s.id !== 'overpass');
    const judge = core.length > 0 ? core : ms;
    const state: SourceStatus['state'] = judge.some((s) => s.state === 'pending')
      ? 'pending'
      : judge.some((s) => s.state === 'ok')
        ? 'ok'
        : judge.some((s) => s.state === 'failed')
          ? 'failed'
          : 'empty';
    const partial = judge.some((s) => s.partial);
    return [{ group, state: state === 'empty' && ms.some((s) => s.count > 0) ? 'ok' : state, count: ms.reduce((n, s) => n + s.count, 0), partial }];
  });
}

const list = (xs: readonly string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n: number): string => `${n} place${n === 1 ? '' : 's'}`;

export interface SourceLine {
  /** loading: still waiting; done: quiet caption; warn: amber note about gaps; error: nothing to show. */
  tone: 'loading' | 'done' | 'warn' | 'error';
  text: string;
  retry: boolean;
}

export interface SourceMeta {
  /** `thin`: few cafés and restaurants came back (the composite provider says so). */
  everydayCoverage?: 'good' | 'thin' | null | undefined;
}

export const THIN_NOTE = 'Few cafés and restaurants found here — public map data may be incomplete.';

/**
 * What the screen says about where the places come from, truthfully for every state. While waiting: "Found 46
 * places · still loading more…". When finished the amber note appears ONLY for thin everyday coverage or a failed
 * non-bonus source; otherwise a quiet "Sources: Wikipedia, Wikidata and OpenStreetMap" (the count lives in the list heading).
 */
export function sourceLine(sources: readonly SourceStatus[], terminal: boolean, count: number, meta: SourceMeta = {}): SourceLine | null {
  const gs = groupSources(sources);
  if (gs.length === 0) return null;
  if (!terminal) {
    // any source still pending, the optional Overpass included: more places may still arrive
    if (!sources.some((s) => s.state === 'pending')) return null;
    const pending = gs.filter((g) => g.state === 'pending').map((g) => GROUP_LABEL[g.group]);
    return count === 0
      ? { tone: 'loading', text: `Searching ${list(pending.length > 0 ? pending : ['public map data'])}…`, retry: false }
      : { tone: 'loading', text: `Found ${plural(count)} · still loading more…`, retry: false };
  }
  const failed = gs.filter((g) => g.state === 'failed' || g.state === 'pending');
  if (count === 0) {
    return failed.length > 0
      ? { tone: 'error', text: `Could not reach ${list(failed.map((g) => GROUP_LABEL[g.group]))} right now.`, retry: true }
      : { tone: 'done', text: 'No places found here in Wikipedia, Wikidata or OpenStreetMap.', retry: false };
  }
  const from = gs.filter((g) => g.count > 0).map((g) => GROUP_LABEL[g.group]);
  const caption = `Sources: ${list(from.length > 0 ? from : ['public map data'])}`;
  const gaps: string[] = [];
  const thin = meta.everydayCoverage === 'thin';
  if (thin) gaps.push(THIN_NOTE);
  const osm = gs.find((g) => g.group === 'osm');
  if (osm && (osm.state === 'failed' || osm.state === 'pending' || osm.partial) && !thin) gaps.push('OpenStreetMap did not answer in full, so some places may be missing.');
  const wd = gs.find((g) => g.group === 'wikidata');
  if (wd && (wd.state === 'failed' || wd.state === 'pending' || wd.partial)) gaps.push('Wikidata did not answer in full, so some well-known places may be missing.');
  const wp = gs.find((g) => g.group === 'wikipedia');
  if (wp && (wp.state === 'failed' || wp.state === 'pending') && gaps.length === 0) gaps.push('Wikipedia did not answer.');
  if (gaps.length > 0) return { tone: 'warn', text: gaps.join(' '), retry: true };
  return { tone: 'done', text: caption, retry: false };
}

/** Header of the result list: "161 places", or "Showing 5 of 161 places · filters on" when filters hide some. */
export function resultsHeading(shown: number, total: number, loading: boolean): { text: string; filtered: boolean } {
  if (loading && shown === 0) return { text: 'Searching…', filtered: false };
  const noun = (n: number): string => `place${n === 1 ? '' : 's'}`;
  if (shown < total) return { text: `Showing ${shown} of ${total} ${noun(total)} · filters on`, filtered: true };
  return { text: `${total} ${noun(total)}`, filtered: false };
}
