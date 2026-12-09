import { CompositePlacesProvider, isGooglePhotoName, type PlaceDetails, type PlacesProvider } from '@detour/providers';
import type { Category, PhotoMeta } from '@detour/shared';
import { useStore } from '../state/store';
import { SessionCache } from '../engine/sessionCache';
import { lookupsAllowed } from './lookupGate';
import { googleSession, useGoogle } from './google/session';

let provider: PlacesProvider | null = null;

/**
 * Build-time knob for the e2e dev server only (a few Nominatim keyword searches instead of 20, so a mocked Discover
 * query ends in seconds): `VITE_NOMINATIM_MAX_REQUESTS`. Unset in every real build.
 */
const nominatimMax = (): number | undefined => {
  const n = Number((import.meta as { env?: Record<string, string | undefined> }).env?.VITE_NOMINATIM_MAX_REQUESTS);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
};

/**
 * THE one place where the app's places provider is created: Wikipedia, Wikidata and OpenStreetMap
 * (Nominatim, Overpass last and optional) combined, with Wikimedia Commons photos. All keyless and CORS-open;
 * every source has its own timeout; results are cached in sessionStorage.
 * The mock provider is for tests only (setPlaces) and is never created here.
 */
export function getKeyless(): PlacesProvider {
  // own prefix and cap: big nearby responses must not evict the travel-time cache of the engine
  const max = nominatimMax();
  return (provider ??= new CompositePlacesProvider({ cache: new SessionCache({ name: 'osm', maxBytes: 3_000_000 }), ...(max ? { nominatimMaxRequests: max } : {}) }));
}

/**
 * What Discover (and the sheet) ask: the keyless composite, with Google's ratings laid over it once the owner has signed
 * in and confirmed the first lookups (services/google). Without the Google build variables this IS the composite.
 */
export function getPlaces(): PlacesProvider {
  return googleSession().searchProvider(getKeyless());
}

/** Capabilities of the places provider, following sign-in (ratings and price appear only with Google). */
export function usePlacesCaps(): PlacesProvider['capabilities'] {
  useGoogle();
  return getPlaces().capabilities;
}

/** Tests: inject a provider (null = back to the default). */
export function setPlaces(p: PlacesProvider | null): void {
  provider = p;
  photoCache.clear();
}

// ───────────── photos of a place (candidates and saved places) ─────────────

export interface PhotoInfo {
  /** Directly loadable image URL. */
  url: string;
  /** Attribution page (Commons file page). */
  credit?: string;
  /** Google photos: the authors, which must be shown with the image. */
  authors?: { name: string; uri?: string }[];
  google?: true;
  /** Absent = a real photo. `nearby`: taken near the place; `aerial`: a map-tile view of the spot. */
  kind?: PhotoMeta['kind'];
  source?: PhotoMeta['source'];
  author?: string;
  license?: string;
  focus?: { x: number; y: number };
}

const infoOfMeta = (m: PhotoMeta, url: string): PhotoInfo => ({
  url,
  ...(m.creditUrl ? { credit: m.creditUrl } : {}),
  ...(m.kind !== 'photo' ? { kind: m.kind } : {}),
  source: m.source,
  ...(m.credit ? { author: m.credit } : {}),
  ...(m.license ? { license: m.license } : {}),
  ...(m.focus ? { focus: m.focus } : {}),
});

/** Commons file page of a `Special:FilePath/<file>` URL or an upload.wikimedia.org URL. */
export function creditFromUrl(url: string): string | undefined {
  const a = /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^?#]+)/.exec(url);
  if (a?.[1]) return `https://commons.wikimedia.org/wiki/File:${a[1]}`;
  const b = /^https:\/\/upload\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/.exec(url);
  if (b?.[1]) return `https://commons.wikimedia.org/wiki/File:${b[1]}`;
  return undefined;
}

export interface PhotoSeed {
  id: string;
  name: string;
  coords: { lat: number; lng: number } | null;
  photos?: readonly string[] | undefined;
  photoCredits?: readonly string[] | undefined;
  /** Google photo authors (parallel to `photos` entries that are Google photo names). */
  photoAttributions?: readonly (readonly { name: string; uri?: string }[])[] | undefined;
  wikidata?: string | undefined;
  wikipedia?: string | undefined;
  commons?: string | undefined;
  category?: Category | undefined;
  city?: string | undefined;
  countryCode?: string | undefined;
}

type PhotosFor = (p: Pick<PlaceDetails, 'wikidata' | 'wikipedia' | 'commons'>, width?: number) => Promise<{ photos: string[]; photoCredits: string[] }>;
const photosForOf = (p: PlacesProvider): PhotosFor | null => {
  const f = (p as unknown as { photosFor?: PhotosFor }).photosFor;
  return typeof f === 'function' ? f.bind(p) : null;
};

const photoKey = (u: string): string => (/Special:FilePath\/([^?#]+)/.exec(u)?.[1] ?? u).toLowerCase();

const photoCache = new Map<string, Promise<PhotoInfo[]>>();
let running = 0;
const waiting: Array<() => void> = [];
const LIMIT = 4;
async function slot<T>(job: () => Promise<T>): Promise<T> {
  if (running >= LIMIT) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await job();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Seed for a nearby candidate (its OSM tags already name the Wikimedia items). */
export const seedOfCandidate = (d: PlaceDetails): PhotoSeed => ({
  id: d.placeId,
  name: d.name,
  coords: d.coords,
  photos: d.photos,
  photoCredits: d.photoCredits,
  photoAttributions: d.photoAttributions,
  wikidata: d.wikidata,
  wikipedia: d.wikipedia,
  commons: d.commons,
  category: d.category,
});

/**
 * Photos of a place at `width`: what the place already carries, then (when `all`, or when it has none)
 * the provider's lazy Wikimedia lookup. `byDetails` asks the provider for the place by name and coordinates
 * (saved places do not carry wikidata ids). Never rejects; never invents an image.
 */
export function resolvePhotos(seed: PhotoSeed, width: number, opts: { all?: boolean; byDetails?: boolean; saved?: boolean; google?: boolean } = {}): Promise<PhotoInfo[]> {
  // a SAVED place's photos are a lookup about it: only through the gate (Discover candidates are not)
  if (opts.saved && !lookupsAllowed()) {
    // an aerial view is a map tile of a place of the trip: it needs no lookup consent
    if (!seed.coords || !useStore.getState().aerialViews) return Promise.resolve([]);
    const c = seed.coords;
    return getKeyless()
      .aerialPhoto?.({ id: seed.id, lat: c.lat, lng: c.lng })
      .then((m) => [infoOfMeta(m, m.url)], (): PhotoInfo[] => []) ?? Promise.resolve([]);
  }
  const aerialOn = useStore.getState().aerialViews;
  const key = `${googleSession().getSnapshot().epoch}|${seed.id}|${width}|${opts.all ? 'all' : 'one'}|${opts.google ? 'g' : ''}|${opts.byDetails ? 'd' : ''}|${aerialOn ? 'a' : ''}`;
  const hit = photoCache.get(key);
  if (hit) return hit;
  const run = async (): Promise<PhotoInfo[]> => {
    const prov = getKeyless();
    const refs: string[] = [...(seed.photos ?? [])];
    const credits: Array<string | undefined> = [...(seed.photoCredits ?? [])];
    const add = (rs: readonly string[], cs: readonly string[] = []): void => {
      rs.forEach((r, i) => {
        if (!refs.includes(r)) {
          refs.push(r);
          credits[refs.length - 1] = cs[i];
        }
      });
    };
    try {
      let src: Pick<PlaceDetails, 'wikidata' | 'wikipedia' | 'commons'> = seed;
      if (opts.byDetails && refs.length === 0 && !seed.wikidata && !seed.wikipedia && !seed.commons) {
        const d = await prov.details({ name: seed.name, ...(seed.coords ? { lat: seed.coords.lat, lng: seed.coords.lng } : {}) });
        if (d) {
          add(d.photos, d.photoCredits ?? []);
          src = d;
        }
      }
      const pf = photosForOf(prov);
      if (pf && (src.wikidata || src.wikipedia || src.commons) && (opts.all || refs.length === 0)) {
        const r = await pf(src, 800);
        add(r.photos, r.photoCredits);
      }
    } catch {
      /* no photos is a fine answer */
    }
    // Google photo names resolve through the signed-in provider (one billed request each: at most 3 per place)
    const gPhotos: PhotoInfo[] = [];
    const names = opts.google ? refs.filter(isGooglePhotoName).slice(0, 3) : []; // list thumbnails never cost a Google request
    const resolver = getPlaces();
    for (const n of names) {
      try {
        const r = await resolver.resolvePhoto?.(n, width);
        if (r?.url) gPhotos.push({ url: r.url, google: true, authors: r.credits.length ? r.credits : (seed.photoAttributions?.[seed.photos?.indexOf(n) ?? -1] ?? []).map((a) => ({ ...a })) });
      } catch {
        /* no photo is a fine answer */
      }
    }
    const direct = refs.flatMap((r, i): PhotoInfo[] => {
      if (isGooglePhotoName(r)) return [];
      let url: string | null = null;
      try {
        url = prov.photoUrl?.(r, width) ?? prov.photoDataUrl?.(r, width) ?? null;
      } catch {
        url = null;
      }
      if (!url) return [];
      const credit = credits[i] ?? creditFromUrl(r);
      return [{ url, ...(credit ? { credit } : {}) }];
    });
    const real = [...gPhotos, ...direct];
    // nothing (or few, in the sheet) from Wikidata / Wikipedia: Commons GeoSearch, Openverse, then an aerial view
    const extra: PhotoInfo[] = [];
    if (seed.coords && prov.fallbackPhotos && (real.length === 0 || (opts.all && real.length < 3))) {
      try {
        const fb = await prov.fallbackPhotos(
          { id: seed.id, name: seed.name, lat: seed.coords.lat, lng: seed.coords.lng, ...(seed.category ? { category: seed.category } : {}), ...(seed.city ? { city: seed.city } : {}) },
          { aerial: real.length === 0 && aerialOn, openverse: real.length === 0, width: Math.max(width, 480) },
        );
        const have = new Set(refs.map(photoKey));
        for (const m of fb.photoMeta) {
          if (have.has(photoKey(m.url))) continue;
          let url: string | null = m.url;
          if (m.url.startsWith('https://commons.wikimedia.org/')) url = prov.photoUrl?.(m.url, width) ?? m.url;
          extra.push(infoOfMeta(m, url));
        }
      } catch {
        /* no photo is a fine answer */
      }
    }
    return [...real, ...extra.filter((e) => !e.kind), ...extra.filter((e) => e.kind === 'nearby'), ...extra.filter((e) => e.kind === 'aerial')];
  };
  const p = slot(run);
  photoCache.set(key, p);
  return p;
}
