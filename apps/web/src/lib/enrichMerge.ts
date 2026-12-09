/**
 * Pure rules for merging background-enrichment results (OpenStreetMap match, reverse geocoding,
 * name-only lookups) into saved places. No I/O and no store access: everything here is unit-tested.
 */
import { mapsUrlFor, type Place, type PlaceDetails, type ReverseGeocode } from '@detour/shared';
import { safeHttpUrl } from './safeUrl';
import { cityKey, placeCity } from '../state/selectors';
import { unifyCityVariants } from './cities';

/**
 * A provider match is trusted for category / hours / visit length at `matchConfidence >= CONFIDENT`.
 * 0.6 is the provider's own "confident" line (OsmPlacesProvider caps every non-confident fallback at 0.59):
 * below it the name only partly agrees with the OSM object, and a wrong "Closed on Monday" is worse than
 * no hours at all.
 */
export const CONFIDENT = 0.6;
/**
 * A name-only place is put on the map from 0.5: it is flagged "Located by name - check it's the right place"
 * with a one-click "Not right" undo, so a plausible hit is more useful than none.
 */
export const LOCATE_MIN = 0.5;

/**
 * Confidence a name-only hit needs: 0.5 as always, but a hit in a country where none of the user's located places is
 * needs 0.6 (a name like "Central Park Cafe" exists in many countries; the user's own countries are the better bet).
 */
export function locateThreshold(known: ReadonlySet<string>, d: Pick<PlaceDetails, 'countryCode'>): number {
  return known.size > 0 && d.countryCode && !known.has(d.countryCode) ? CONFIDENT : LOCATE_MIN;
}

/** Countries of the user's located places, most places first, covering >= 90 % of them (max 6): the search bias for name-only places. */
export function biasCountries(places: readonly Pick<Place, 'countryCode' | 'coords'>[]): string[] {
  const m = new Map<string, number>();
  let n = 0;
  for (const p of places) if (p.coords && p.countryCode) (m.set(p.countryCode, (m.get(p.countryCode) ?? 0) + 1), n++);
  const out: string[] = [];
  let sum = 0;
  for (const [cc, c] of [...m].sort((a, b) => b[1] - a[1])) {
    out.push(cc);
    sum += c;
    if (sum >= 0.9 * n || out.length >= 6) break;
  }
  return out;
}

export type Track = 'details' | 'city' | 'resolved';
export type TrackStatus = 'pending' | 'done' | 'none' | 'error';
export type EnrichEntry = { [K in Track]?: TrackStatus };
export type EnrichMap = Record<string, EnrichEntry>;

export interface EnrichBatch {
  /** Status marks only (pending / error), no data. */
  marks?: Array<{ id: string; track: Track; status: TrackStatus }>;
  /** `d: null` = the upstream failed for this place (retry later). */
  /**
   * `final: false` = a provisional streamed answer: confident data is applied, the status stays as it is. A `null`
   * answer that is `final` means the provider had nothing usable for the place (nothing to retry): status `none`.
   */
  details?: Array<{ id: string; d: PlaceDetails | null; final?: boolean }>;
  city?: Array<{ id: string; geo: ReverseGeocode }>;
  /** Google Places answers for saved places (session-only content; see applyGoogle). */
  google?: Array<{ id: string; d: PlaceDetails }>;
  /** Signed out: take every piece of Google content back off the places. */
  googleClear?: boolean;
  resolved?: Array<{ id: string; d: PlaceDetails | null }>;
}

export interface EnrichInput {
  places: Place[];
  unresolved: Place[];
  enrich: EnrichMap;
  countries: Record<string, boolean>;
  cities: Record<string, boolean>;
}

export interface EnrichOutput extends EnrichInput {
  /** Ids whose hours / visit length / category changed (the plan may need re-timing). */
  timingChanged: string[];
  /** Places that moved from `unresolved` onto the map. */
  located: Place[];
  changed: boolean;
}

export { safeHttpUrl };

const PHOTO_HOSTS = /^(commons|upload|[a-z]{2,3}\.wikipedia|thumb)\.wikimedia\.org$|^[a-z]{2,3}\.wikipedia\.org$/;
/** Photos come from Wikimedia only (https). */
export function safePhoto(u: unknown): string | undefined {
  const href = safeHttpUrl(u);
  if (!href?.startsWith('https://')) return undefined;
  return PHOTO_HOSTS.test(new URL(href).hostname) ? href : undefined;
}

const sameJson = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Fold a confident provider match into a place. Never overwrites a manual category. */
export function applyDetails(p: Place, d: PlaceDetails): { place: Place; timingChanged: boolean } {
  const next: Place = { ...p };
  if (p.categorySource !== 'manual' && d.category !== 'other') {
    next.category = d.category;
    next.categorySource = 'provider';
  }
  // null = "OSM knows the place but has no opening hours": better than undefined (= never looked up)
  if (d.hours !== undefined) next.hours = d.hours;
  if (Number.isFinite(d.visitMinutes) && d.visitMinutes > 0) next.visitMinutes = Math.round(d.visitMinutes);
  const photos: string[] = [];
  const credits: string[] = [];
  (d.photos ?? []).forEach((u, i) => {
    const ok = safePhoto(u);
    if (!ok) return;
    photos.push(ok);
    credits.push(safeHttpUrl(d.photoCredits?.[i]) ?? '');
  });
  if (photos.length > 0) {
    next.photos = photos;
    if (credits.some(Boolean)) next.photoCredits = credits;
    else delete next.photoCredits;
  }
  if (typeof d.popularity === 'number' && Number.isFinite(d.popularity)) next.popularity = Math.max(0, Math.min(100, Math.round(d.popularity)));
  const site = safeHttpUrl(d.website);
  if (site) next.website = site;
  if (!p.countryCode && d.countryCode && /^[A-Z]{2}$/.test(d.countryCode)) next.countryCode = d.countryCode;
  const timingChanged =
    next.category !== p.category || !sameJson(next.hours, p.hours) || next.visitMinutes !== p.visitMinutes;
  const dirty = timingChanged || !sameJson(next.photos, p.photos) || !sameJson(next.photoCredits, p.photoCredits) || next.website !== p.website || next.popularity !== p.popularity || next.countryCode !== p.countryCode;
  return { place: dirty ? next : p, timingChanged };
}

/**
 * Lay a confident Google answer over a saved place: rating, rating count, price level and opening hours. The place's
 * own type, photos and links are not touched. The hours are marked `hoursSource: 'google'` so that they never reach a
 * file or a link (lib/tripFile strips them). A Google answer with no hours leaves the keyless hours alone.
 */
export function applyGoogle(p: Place, d: PlaceDetails): { place: Place; timingChanged: boolean } {
  const next: Place = { ...p };
  if (d.rating !== null && Number.isFinite(d.rating)) next.rating = d.rating;
  if (d.ratingCount !== null && Number.isFinite(d.ratingCount)) next.ratingCount = d.ratingCount;
  if (d.priceLevel !== null && Number.isFinite(d.priceLevel)) next.priceLevel = d.priceLevel;
  if (d.hours) {
    next.hours = d.hours;
    next.hoursSource = 'google';
  }
  const timingChanged = !sameJson(next.hours, p.hours);
  const dirty = timingChanged || next.rating !== p.rating || next.ratingCount !== p.ratingCount || next.priceLevel !== p.priceLevel;
  return { place: dirty ? next : p, timingChanged };
}

/** Everything Google gave a place, removed (sign-out, export). Hours go too when they were Google's. */
export function stripGoogle(p: Place): Place {
  const { rating: _r, ratingCount: _c, priceLevel: _p, hoursSource, hours, ...rest } = p;
  return hoursSource === 'google' ? (rest as Place) : ({ ...rest, ...(hours !== undefined ? { hours } : {}) } as Place);
}

/** Name-only place + a lookup hit -> a mapped place flagged `coordsSource: 'lookup'`. */
export function locatePlace(p: Place, d: PlaceDetails): Place {
  const coords = d.coords as NonNullable<PlaceDetails['coords']>;
  const base: Place = {
    ...p,
    coords,
    coordsSource: 'lookup',
    mapsUrl: mapsUrlFor({ ...(p.cid ? { cid: p.cid } : {}), coords, name: p.name }),
  };
  if (!base.address && d.address) base.address = d.address.slice(0, 300);
  if (!base.countryCode && d.countryCode && /^[A-Z]{2}$/.test(d.countryCode)) base.countryCode = d.countryCode;
  return base;
}

const AREA = /^Area \d+$/;
/** The city is a guess worth replacing: missing, the "Elsewhere" fallback or a local "Area N" cluster label. */
export const placeholderCity = (p: Place): boolean => !p.city || p.city === 'Elsewhere' || AREA.test(p.city);
/** Places a reverse lookup can improve (city placeholder or no country). */
export const needsCity = (p: Place): boolean => !!p.coords && (placeholderCity(p) || !p.countryCode);

export function applyCity(p: Place, g: ReverseGeocode): Place {
  const next = { ...p };
  if (placeholderCity(p) && g.city) next.city = g.city;
  if (!p.region && g.region) next.region = g.region;
  if (!p.countryCode && g.countryCode && /^[A-Z]{2}$/.test(g.countryCode)) next.countryCode = g.countryCode;
  return next.city === p.city && next.region === p.region && next.countryCode === p.countryCode ? p : next;
}

/**
 * Keep the user's scope when better data renames a city or fills a missing country: the selection flag of
 * the old key moves to the new one (a selected city stays selected; an unselected one stays unselected;
 * when the new key already exists a selected old key wins, so nothing the user picked drops out).
 * Keys nobody uses any more are removed.
 */
export function migrateSelection(
  before: Place[],
  after: Place[],
  sel: { cities: Record<string, boolean>; countries: Record<string, boolean> },
): { cities: Record<string, boolean>; countries: Record<string, boolean> } {
  const cities = { ...sel.cities };
  const countries = { ...sel.countries };
  const afterById = new Map(after.map((p) => [p.id, p]));
  const touched = new Set<string>();
  for (const b of before) {
    const a = afterById.get(b.id);
    if (!a) continue;
    const oldCC = b.countryCode ?? '??';
    const newCC = a.countryCode ?? '??';
    if (oldCC !== newCC && oldCC in countries) {
      if (!(newCC in countries)) countries[newCC] = countries[oldCC] === true;
      else if (countries[oldCC]) countries[newCC] = true;
    }
    const oldKey = cityKey(b.countryCode, placeCity(b));
    const newKey = cityKey(a.countryCode, placeCity(a));
    if (oldKey === newKey) continue;
    touched.add(oldKey);
    if (oldKey in cities) {
      if (!(newKey in cities)) cities[newKey] = cities[oldKey] === true;
      else if (cities[oldKey]) cities[newKey] = true;
    }
  }
  const used = new Set(after.map((p) => cityKey(p.countryCode, placeCity(p))));
  for (const k of touched) if (!used.has(k)) delete cities[k];
  // the "no country" flag goes away once every place has one
  if (!after.some((p) => !p.countryCode)) delete countries['??'];
  return { cities, countries };
}

const bump = (enrich: EnrichMap, id: string, track: Track, status: TrackStatus): EnrichMap => {
  const cur = enrich[id];
  return cur?.[track] === status ? enrich : { ...enrich, [id]: { ...cur, [track]: status } };
};

/** Apply one batch to a snapshot (pure). Results for places that no longer exist are ignored. */
export function reduceEnrichment(s: EnrichInput, batch: EnrichBatch): EnrichOutput {
  let places = s.places;
  let unresolved = s.unresolved;
  let enrich = s.enrich;
  const timing = new Set<string>();
  const located: Place[] = [];
  const idx = new Map(places.map((p, i) => [p.id, i]));
  const patched = new Map<string, Place>();
  const cur = (id: string): Place | undefined => patched.get(id) ?? (idx.has(id) ? places[idx.get(id)!] : undefined);

  for (const m of batch.marks ?? []) {
    if (cur(m.id) || unresolved.some((u) => u.id === m.id)) enrich = bump(enrich, m.id, m.track, m.status);
  }
  for (const { id, d } of batch.google ?? []) {
    const p = cur(id);
    if (!p || (d.matchConfidence ?? 0) < CONFIDENT) continue;
    const r = applyGoogle(p, d);
    if (r.place !== p) patched.set(id, r.place);
    if (r.timingChanged) timing.add(id);
  }
  if (batch.googleClear) {
    for (const p of places) {
      const c = cur(p.id) as Place;
      if (c.rating === undefined && c.ratingCount === undefined && c.priceLevel === undefined && c.hoursSource === undefined) continue;
      patched.set(p.id, stripGoogle(c));
      if (c.hoursSource === 'google') {
        timing.add(p.id);
        // the keyless lookup runs again for the hours Google had replaced
        if (enrich[p.id]?.details) {
          const { details: _d, ...restE } = enrich[p.id] as EnrichEntry;
          enrich = { ...enrich, [p.id]: restE };
        }
      }
    }
  }
  for (const { id, d, final } of batch.details ?? []) {
    const p = cur(id);
    if (!p) continue;
    if (!d) {
      if (final !== false) enrich = bump(enrich, id, 'details', final === true ? 'none' : 'error');
      continue;
    }
    if ((d.matchConfidence ?? 0) >= CONFIDENT) {
      const r = applyDetails(p, d);
      if (r.place !== p) patched.set(id, r.place);
      if (r.timingChanged) timing.add(id);
      if (final !== false) enrich = bump(enrich, id, 'details', 'done');
    } else if (final !== false) enrich = bump(enrich, id, 'details', 'none');
  }
  const knownCountries = new Set(places.flatMap((p) => (p.coords && p.countryCode ? [p.countryCode] : [])));
  for (const { id, d } of batch.resolved ?? []) {
    const u = unresolved.find((x) => x.id === id);
    if (!u) continue;
    if (!d) {
      enrich = bump(enrich, id, 'resolved', 'error');
      continue;
    }
    if (d.resolved && d.coords && Number.isFinite(d.coords.lat) && Number.isFinite(d.coords.lng) && (d.matchConfidence ?? 0) >= locateThreshold(knownCountries, d)) {
      let p: Place = locatePlace(u, d);
      if ((d.matchConfidence ?? 0) >= CONFIDENT) {
        const r = applyDetails(p, d);
        p = r.place;
        enrich = bump(enrich, id, 'details', 'done');
      } else enrich = bump(enrich, id, 'details', 'none');
      located.push(p);
      enrich = bump(enrich, id, 'resolved', 'done');
    } else enrich = bump(enrich, id, 'resolved', 'none');
  }
  for (const { id, geo } of batch.city ?? []) {
    const p = cur(id);
    if (!p) continue;
    const n = applyCity(p, geo);
    if (n !== p) patched.set(id, n);
    enrich = bump(enrich, id, 'city', n !== p ? 'done' : 'none');
  }

  if (patched.size > 0) places = places.map((p) => patched.get(p.id) ?? p);
  if (located.length > 0) {
    const ids = new Set(located.map((p) => p.id));
    unresolved = unresolved.filter((u) => !ids.has(u.id));
    places = [...places, ...located.filter((p) => !idx.has(p.id))];
  }
  const unified = unifyCityVariants(places);
  const renamed = unified !== places;
  places = unified;
  const sel = patched.size > 0 || renamed ? migrateSelection(s.places, places, s) : { cities: s.cities, countries: s.countries };
  const changed = places !== s.places || unresolved !== s.unresolved || enrich !== s.enrich;
  return { places, unresolved, enrich, cities: sel.cities, countries: sel.countries, timingChanged: [...timing], located, changed };
}

/** A located place the user rejected goes back to the "saved by name only" list. */
export function unlocatePlace(p: Place): Place {
  const { city: _c, region: _r, ...rest } = p;
  return { ...rest, coords: null, coordsSource: 'none' };
}
