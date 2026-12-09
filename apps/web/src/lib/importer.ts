import { mapsUrlFor, type LatLng, type Place } from '@detour/shared';
import { guessCategory } from './categoryGuess';

export interface ImportStats {
  /** Features in the file. */
  total: number;
  /** Resulting places that have coordinates (from the export or recovered from the URL). */
  withCoords: number;
  recoveredFromUrl: number;
  unresolved: number;
  duplicatesRemoved: number;
  /** Places whose export had a `location` but no country_code. */
  missingCountry: number;
  /** Malformed features that were ignored. */
  skipped: number;
}

export interface ImportResult {
  places: Place[];
  unresolved: Place[];
  stats: ImportStats;
}

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() !== '' ? v : undefined;

function validCoords(c: unknown): LatLng | null {
  if (!Array.isArray(c) || c.length < 2) return null;
  const [lng, lat] = c as unknown[];
  if (typeof lng !== 'number' || typeof lat !== 'number') return null;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat, lng };
}

interface UrlInfo {
  cid?: string;
  ftid?: string;
  q?: string;
  qCoords?: LatLng;
}

function parseUrl(raw: string | undefined): UrlInfo {
  const out: UrlInfo = {};
  if (!raw) return out;
  const query = raw.split('#')[0]?.split('?')[1] ?? '';
  for (const part of query.split('&')) {
    const eq = part.indexOf('=');
    const key = eq < 0 ? part : part.slice(0, eq);
    const val = eq < 0 ? '' : part.slice(eq + 1);
    let dec = val;
    try {
      dec = decodeURIComponent(val.replace(/\+/g, ' '));
    } catch {
      /* keep raw */
    }
    if (key === 'cid' && /^\d+$/.test(val)) out.cid = val;
    else if (key === 'ftid' && dec) out.ftid = dec;
    else if (key === 'q' && dec) out.q = dec;
  }
  if (out.q) {
    const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(out.q);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) {
        out.qCoords = { lat, lng };
      }
    }
  }
  return out;
}

const round5 = (n: number): string => n.toFixed(5);
const normName = (s: string): string => s.normalize('NFKC').toLocaleLowerCase().replace(/\s+/g, ' ').trim();

function dedupeKeys(p: Place): string[] {
  const keys: string[] = [];
  if (p.cid) keys.push(`cid:${p.cid}`);
  if (p.ftid) keys.push(`ftid:${p.ftid}`);
  if (p.coords) keys.push(`nc:${normName(p.name)}|${round5(p.coords.lat)},${round5(p.coords.lng)}`);
  else if (!p.cid && !p.ftid) keys.push(`n:${normName(p.name)}`);
  return keys;
}

const differs = (a?: string, b?: string): boolean => !!a && !!b && a !== b;
const conflicting = (a: Place, b: Place): boolean => differs(a.cid, b.cid) || differs(a.ftid, b.ftid);

interface Parsed {
  place: Place;
  hadLocation: boolean;
  recovered: boolean;
}

function parseFeature(f: unknown): Parsed | null {
  if (!isObj(f) || !isObj(f.properties)) return null;
  const props = f.properties;
  const loc = isObj(props.location) ? props.location : undefined;
  const url = parseUrl(str(props.google_maps_url));
  const savedAt = str(props.date);

  let coords = validCoords(isObj(f.geometry) ? f.geometry.coordinates : undefined);
  let coordsSource: Place['coordsSource'] = coords ? 'export' : 'none';
  let recovered = false;

  let name = str(loc?.name);
  const address = str(loc?.address);
  if (!coords && url.qCoords) {
    coords = url.qCoords;
    coordsSource = 'url';
    recovered = true;
  }
  if (!name) {
    if (url.q && !url.qCoords) name = url.q;
    else if (coords) name = `Dropped pin (${coords.lat}, ${coords.lng})`;
    else if (address) name = address;
    else if (url.ftid) name = 'Saved place';
  }
  // Nothing identifies this feature at all.
  if (!name || (!coords && !url.cid && !url.ftid && !url.q)) return null;

  const cc = str(loc?.country_code)?.toUpperCase();
  const { cid, ftid } = url;
  const id = cid ? `cid:${cid}` : ftid ? `ftid:${ftid}` : coords ? `ll:${coords.lat},${coords.lng}` : null;
  if (!id) return null;

  const place: Place = {
    id,
    name,
    coords,
    coordsSource,
    mapsUrl: mapsUrlFor({ cid, coords, name }),
    category: guessCategory(name, address),
    categorySource: 'guess',
    mustSee: false,
    source: 'import',
    lists: ['Starred'],
  };
  if (address) place.address = address;
  if (cc) place.countryCode = cc;
  if (cid) place.cid = cid;
  if (ftid) place.ftid = ftid;
  if (savedAt) place.savedAt = savedAt;
  return { place, hadLocation: !!loc, recovered };
}

const time = (p: Place): number => {
  const t = p.savedAt ? Date.parse(p.savedAt) : NaN;
  return Number.isNaN(t) ? Infinity : t;
};

export function parseSavedPlaces(json: unknown): ImportResult {
  if (!isObj(json)) {
    throw new ImportError('This does not look like a Google Takeout "Saved Places.json" file (expected a JSON object).');
  }
  if (json.type !== 'FeatureCollection') {
    throw new ImportError('This file is not a GeoJSON FeatureCollection. Please choose "Saved Places.json" from Google Takeout.');
  }
  if (!Array.isArray(json.features)) {
    throw new ImportError('The file has no list of features. Please choose "Saved Places.json" from Google Takeout.');
  }
  if (json.features.length === 0) {
    throw new ImportError('The file contains no saved places.');
  }

  let skipped = 0;
  let duplicatesRemoved = 0;
  const kept: Array<Parsed | null> = [];
  const index = new Map<string, number>();

  for (const f of json.features as unknown[]) {
    const parsed = parseFeature(f);
    if (!parsed) {
      skipped++;
      continue;
    }
    const keys = dedupeKeys(parsed.place);
    let at = -1;
    for (const k of keys) {
      const hit = index.get(k);
      if (hit === undefined) continue;
      // Name+coords is a weak signal: two different Google identities are distinct places.
      if (k.startsWith('nc:') && conflicting(parsed.place, kept[hit]!.place)) continue;
      at = hit;
      break;
    }
    if (at < 0) {
      kept.push(parsed);
      at = kept.length - 1;
    } else {
      duplicatesRemoved++;
      const prev = kept[at]!;
      if (time(parsed.place) < time(prev.place)) kept[at] = parsed;
    }
    for (const k of dedupeKeys(kept[at]!.place)) index.set(k, at);
    for (const k of keys) index.set(k, at);
  }

  const items = kept.filter((x): x is Parsed => x !== null);
  const places = items.map((x) => x.place);
  const unresolved = places.filter((p) => p.coords === null);
  if (places.length === 0) {
    throw new ImportError('None of the entries in this file could be read as saved places.');
  }
  return {
    places,
    unresolved,
    stats: {
      total: (json.features as unknown[]).length,
      withCoords: places.length - unresolved.length,
      recoveredFromUrl: items.filter((x) => x.recovered).length,
      unresolved: unresolved.length,
      duplicatesRemoved,
      missingCountry: items.filter((x) => x.hadLocation && !x.place.countryCode).length,
      skipped,
    },
  };
}
