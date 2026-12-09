/**
 * Places API (New) provider, API-key or OAuth-token authenticated.
 *
 * NOT TESTED AGAINST THE REAL API (no live key/token yet): request shapes follow the documentation and only the
 * pure mapping code plus mocked-fetch flows are unit-tested with hand-written payloads.
 *
 * Docs relied on:
 *  - Auth (OAuth bearer + X-Goog-User-Project, scope cloud-platform):
 *    https://developers.google.com/maps/documentation/places/web-service/get-api-key
 *  - Text Search (New) `places:searchText` (`pageSize`, `locationBias.circle`, `regionCode`, X-Goog-FieldMask required):
 *    https://developers.google.com/maps/documentation/places/web-service/text-search
 *  - Nearby Search (New) `places:searchNearby` (`includedTypes` = Table A only, max 20 results, `rankPreference`):
 *    https://developers.google.com/maps/documentation/places/web-service/nearby-search
 *  - Place Details (New) `GET /v1/places/{id}`:
 *    https://developers.google.com/maps/documentation/places/web-service/place-details
 *  - Place Photos (New) `GET /v1/{name}/media?maxWidthPx&skipHttpRedirect=true` -> `{ name, photoUri }`, 1..4800 px,
 *    "you cannot cache a photo name", authorAttributions must be shown:
 *    https://developers.google.com/maps/documentation/places/web-service/place-photos
 *  - Type lists (Table A = filterable, Table B = response only): https://developers.google.com/maps/documentation/places/web-service/place-types
 *  - Billing: a request is billed at the HIGHEST SKU among the fields in its mask. Field -> SKU (as read on
 *    https://developers.google.com/maps/billing-and-pricing/sku-details/places):
 *      Essentials IDs Only: id, name, photos (Place Details only), attributions
 *      Essentials (Details): formattedAddress, location, types   (Text/Nearby Search list them under Pro)
 *      Pro: displayName, primaryType, googleMapsUri, businessStatus, (Search only: formattedAddress, location, types, photos)
 *      Enterprise: rating, userRatingCount, priceLevel, regularOpeningHours, websiteUri, phone numbers
 *      Enterprise + Atmosphere: reviews, editorialSummary, servesX, ... (NEVER requested here)
 *      Place Photos media request: SKU "Place Details Photos" (Enterprise), billed per successful request.
 *    Ratings, price and hours are Enterprise fields, so every search/details call below is billed at Enterprise.
 *    There is no cheaper way to get ratings; the budget below is the cost control.
 *  - Caching terms (https://developers.google.com/maps/documentation/places/web-service/policies): Google Maps content
 *    must not be pre-fetched, stored or redistributed; ONLY `place.id` may be kept indefinitely (lat/lng at most 30 days).
 *    Photo names must not be cached. We therefore keep everything except ids in the app's SESSION cache only
 *    (sessionStorage in the browser) with a 12 h TTL, and never persist PlaceDetails from this provider elsewhere.
 *    The caller must not write `source: 'google'` fields (rating, hours, photos ...) into long-lived storage.
 *
 * Saved places exported by Google Takeout often carry a `cid` (decimal customer id). Places API (New) has NO
 * documented lookup by cid, so none is attempted. A cid is only used as a tie-breaker: Google returns
 * `googleMapsUri` as `https://maps.google.com/?cid=<cid>`, so a search candidate whose URI carries the same cid is
 * certain to be the saved place.
 */
import {
  DEFAULT_VISIT_MIN,
  mapsUrlFor,
  type Category,
  type HoursInterval,
  type WeeklyHours,
} from '@detour/shared';
import {
  base64url,
  coordKey,
  DAY,
  HOUR,
  ProviderError,
  resolveDeps,
  sha256Hex,
  type KeyValueCache,
  type ProviderDeps,
} from '../core';
import type { BatchOptions } from '../osm/OsmPlacesProvider';
import { pickGoogleMatch } from './googleMatch';
import {
  isIndoor,
  matchesFilters,
  type NearbyQuery,
  type PlaceDetails,
  type PlaceRef,
  type PlacesProvider,
  type ResolvedPhoto,
} from './types';

const BASE = 'https://places.googleapis.com/v1';

/** Session cache lifetime. Google content may only live for the session (see terms above). */
export const GOOGLE_SESSION_TTL = 12 * HOUR;
/** Default per-session cap on upstream requests (every cache miss costs money). */
export const DEFAULT_SESSION_BUDGET = 300;
const MAX_PHOTOS = 5;

/**
 * Field masks. Fields are listed with the SKU they land in (see header); any Enterprise field makes the whole
 * request Enterprise, so these lists carry exactly what PlaceDetails needs and nothing from Atmosphere.
 */
const PLACE_FIELDS = [
  'id', //                 Essentials IDs Only
  'displayName', //        Pro
  'formattedAddress', //   Essentials (Details) / Pro (searches)
  'location', //           Essentials (Details) / Pro (searches)
  'types', //              Essentials (Details) / Pro (searches)
  'primaryType', //        Pro
  'businessStatus', //     Pro
  'googleMapsUri', //      Pro
  'photos', //             Essentials IDs Only (Details) / Pro (searches); includes authorAttributions
  'rating', //             Enterprise
  'userRatingCount', //    Enterprise
  'priceLevel', //         Enterprise
  'regularOpeningHours', // Enterprise
  'websiteUri', //         Enterprise
];
/** `GET /places/{id}` mask (unprefixed). Billed at Place Details Enterprise. */
export const DETAIL_MASK = PLACE_FIELDS.join(',');
/** `places:searchText` / `places:searchNearby` mask (`places.` prefix). Billed at Text/Nearby Search Enterprise. */
export const LIST_MASK = PLACE_FIELDS.map((f) => `places.${f}`).join(',');

// ---------- types -> category ----------

const STRONG: Record<string, Category> = {
  // cafe
  cafe: 'cafe', coffee_shop: 'cafe', tea_house: 'cafe', bakery: 'cafe', ice_cream_shop: 'cafe',
  dessert_shop: 'cafe', coffee_roastery: 'cafe', juice_shop: 'cafe', cat_cafe: 'cafe', dessert_restaurant: 'cafe',
  // food
  restaurant: 'food', bar: 'food', pub: 'food', meal_takeaway: 'food', meal_delivery: 'food',
  food_court: 'food', wine_bar: 'food', fast_food_restaurant: 'food', brunch_restaurant: 'food', night_club: 'activity',
  // viewpoint
  observation_deck: 'viewpoint', scenic_spot: 'viewpoint', lookout: 'viewpoint', viewpoint: 'viewpoint',
  // water
  island: 'water', beach: 'water', marina: 'water', lake: 'water', river: 'water', waterfall: 'water', harbor: 'water',
  // nature
  park: 'nature', national_park: 'nature', state_park: 'nature', hiking_area: 'nature', botanical_garden: 'nature',
  garden: 'nature', nature_reserve: 'nature', campground: 'nature', picnic_ground: 'nature', dog_park: 'nature',
  natural_feature: 'nature', woods: 'nature', city_park: 'nature', nature_preserve: 'nature', mountain_peak: 'nature',
  wildlife_park: 'nature', wildlife_refuge: 'nature',
  // culture
  museum: 'culture', art_gallery: 'culture', art_museum: 'culture', history_museum: 'culture', church: 'culture',
  hindu_temple: 'culture', mosque: 'culture', synagogue: 'culture', place_of_worship: 'culture',
  cultural_landmark: 'culture', historical_landmark: 'culture', historical_place: 'culture', monument: 'culture',
  castle: 'culture', performing_arts_theater: 'culture', concert_hall: 'culture', opera_house: 'culture',
  cultural_center: 'culture', buddhist_temple: 'culture', shinto_shrine: 'culture', amphitheatre: 'culture', library: 'culture', sculpture: 'culture', auditorium: 'culture',
  // shopping
  shopping_mall: 'shopping', market: 'shopping', farmers_market: 'shopping', flea_market: 'shopping',
  department_store: 'shopping', clothing_store: 'shopping', book_store: 'shopping', gift_shop: 'shopping',
  souvenir_shop: 'shopping', jewelry_store: 'shopping', shoe_store: 'shopping', supermarket: 'shopping',
  // activity
  amusement_park: 'activity', aquarium: 'activity', zoo: 'activity', spa: 'activity', wellness_center: 'activity',
  bowling_alley: 'activity', stadium: 'activity', movie_theater: 'activity', casino: 'activity', ski_resort: 'activity',
  golf_course: 'activity', water_park: 'activity', amusement_center: 'activity', adventure_sports_center: 'activity',
  sports_complex: 'activity', swimming_pool: 'activity', gym: 'activity',
  // transport
  airport: 'transport', train_station: 'transport', subway_station: 'transport', bus_station: 'transport',
  transit_station: 'transport', light_rail_station: 'transport', ferry_terminal: 'transport', bus_stop: 'transport',
  taxi_stand: 'transport', cruise_terminal: 'transport',
  // stay
  lodging: 'stay', hotel: 'stay', hostel: 'stay', motel: 'stay', bed_and_breakfast: 'stay', resort_hotel: 'stay',
  guest_house: 'stay', inn: 'stay', extended_stay_hotel: 'stay', cottage: 'stay',
};
/** Generic types: only used when no strong type matched. */
const WEAK: Record<string, Category> = { food: 'food', store: 'shopping', tourist_attraction: 'other' };

/**
 * Map Google place types (primary type first if available) to one of the 11 categories.
 * The first strong match in list order wins; generic types (food, store, ...) are a fallback.
 */
export function typesToCategory(types: string[]): Category {
  for (const t of types) {
    const hit = STRONG[t] ?? (t.endsWith('_restaurant') ? 'food' : undefined);
    if (hit) return hit;
  }
  for (const t of types) {
    const hit = WEAK[t];
    if (hit) return hit;
  }
  return 'other';
}


/**
 * Table A types (valid in `includedTypes`) per category: the reverse of typesToCategory, minus types that are not
 * filterable (Table B / not in either table: lookout, viewpoint, waterfall, harbor, natural_feature,
 * place_of_worship, nature_reserve, souvenir_shop, cruise_terminal). An invalid type makes Google answer 400 for the
 * whole request, so this list is deliberately conservative. `tourist_attraction` is only requested for 'other'.
 */
const NOT_FILTERABLE = new Set([
  'lookout', 'viewpoint', 'waterfall', 'harbor', 'natural_feature', 'place_of_worship', 'nature_reserve',
  'souvenir_shop', 'cruise_terminal', 'meal_delivery',
]);
const reverseTypes = (c: Category): string[] =>
  Object.entries(STRONG).filter(([t, cat]) => cat === c && !NOT_FILTERABLE.has(t)).map(([t]) => t);
export const NEARBY_TYPES: Record<Category, string[]> = {
  food: reverseTypes('food').filter((t) => t !== 'night_club'),
  cafe: reverseTypes('cafe'),
  viewpoint: reverseTypes('viewpoint'),
  nature: reverseTypes('nature'),
  water: reverseTypes('water'),
  culture: reverseTypes('culture'),
  shopping: reverseTypes('shopping'),
  activity: reverseTypes('activity'),
  transport: reverseTypes('transport'),
  stay: reverseTypes('stay'),
  other: ['tourist_attraction'],
};

/** Previous name of NEARBY_TYPES. */
export const CATEGORY_TYPES = NEARBY_TYPES;

/** Up to 3 searchNearby requests per Discover query (20 results each), grouped by what a visitor browses together. */
export const NEARBY_GROUPS: readonly (readonly Category[])[] = [
  ['food', 'cafe'],
  ['culture', 'viewpoint', 'nature', 'water'],
  ['shopping', 'activity', 'stay', 'transport', 'other'],
];
const DEFAULT_NEARBY: readonly Category[] = ['food', 'cafe', 'viewpoint', 'nature', 'water', 'culture', 'shopping', 'activity'];

// ---------- parsing ----------

interface GPoint { day?: number; hour?: number; minute?: number }
export interface GPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  types?: string[];
  primaryType?: string;
  businessStatus?: string;
  rating?: number;
  userRatingCount?: number;
  priceLevel?: string;
  regularOpeningHours?: { periods?: { open?: GPoint; close?: GPoint }[] };
  photos?: { name?: string; authorAttributions?: { displayName?: string; uri?: string }[] }[];
  googleMapsUri?: string;
  websiteUri?: string;
}

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_FREE: 0,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

/**
 * Google periods use day 0 = Sunday, same as WeeklyHours. A period that closes on a later day (or at/before its
 * opening time on the same day) yields close > 1440. A single open period without `close` at Sunday 00:00 means 24/7.
 */
export function parseHours(h: GPlace['regularOpeningHours']): WeeklyHours | null {
  const periods = h?.periods;
  if (!periods || periods.length === 0) return null;
  const week: HoursInterval[][] = [[], [], [], [], [], [], []];
  for (const p of periods) {
    const o = p.open;
    if (!o || typeof o.day !== 'number' || o.day < 0 || o.day > 6) continue;
    const open = (o.hour ?? 0) * 60 + (o.minute ?? 0);
    if (!p.close) {
      if (periods.length === 1 && o.day === 0 && open === 0) {
        return [0, 1, 2, 3, 4, 5, 6].map(() => [{ open: 0, close: 1440 }]) as WeeklyHours;
      }
      week[o.day]?.push({ open, close: 1440 });
      continue;
    }
    let close = (p.close.hour ?? 0) * 60 + (p.close.minute ?? 0);
    const dayDiff = (((p.close.day ?? o.day) - o.day) % 7 + 7) % 7;
    if (dayDiff > 0) close += 1440 * dayDiff;
    else if (close <= open) close += 1440;
    week[o.day]?.push({ open, close });
  }
  for (const d of week) d.sort((a, b) => a.open - b.open);
  return week as WeeklyHours;
}

const PHOTO_NAME_RE = /^places\/[\w-]+\/photos\/[\w-]+$/;
const legacyPhotoRef = (name: string): string => base64url(new TextEncoder().encode(name));
/** Photo resource name from either the raw name (`places/X/photos/Y`) or the old base64url-encoded ref. */
export function decodePhotoRef(ref: string): string | null {
  if (PHOTO_NAME_RE.test(ref)) return ref;
  try {
    const b64 = ref.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const name = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    return PHOTO_NAME_RE.test(name) ? name : null;
  } catch {
    return null;
  }
}
/** True for a `photos[]` entry produced by this provider (resolve it with resolvePhoto, not as a URL). */
export const isGooglePhotoName = (ref: string): boolean => PHOTO_NAME_RE.test(ref);
export { legacyPhotoRef };

export function parseGooglePlace(g: GPlace): PlaceDetails | null {
  if (!g.id || !g.displayName?.text) return null;
  const types = [...(g.primaryType ? [g.primaryType] : []), ...(g.types ?? [])];
  const category = typesToCategory(types);
  const lat = g.location?.latitude;
  const lng = g.location?.longitude;
  const coords = typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;
  const photos = (g.photos ?? []).filter((p) => p.name && PHOTO_NAME_RE.test(p.name)).slice(0, MAX_PHOTOS);
  const attributions = photos.map((p) =>
    (p.authorAttributions ?? []).flatMap((a) => (a.displayName || a.uri ? [{ name: a.displayName ?? '', ...(a.uri ? { uri: a.uri } : {}) }] : [])),
  );
  const out: PlaceDetails = {
    placeId: g.id,
    name: g.displayName.text,
    address: g.formattedAddress ?? '',
    coords,
    category,
    providerTypes: g.types ?? [],
    rating: typeof g.rating === 'number' ? g.rating : null,
    ratingCount: typeof g.userRatingCount === 'number' ? g.userRatingCount : null,
    priceLevel: g.priceLevel !== undefined ? (PRICE_LEVELS[g.priceLevel] ?? null) : null,
    hours: parseHours(g.regularOpeningHours),
    visitMinutes: DEFAULT_VISIT_MIN[category],
    photos: photos.map((p) => p.name as string),
    indoor: isIndoor(category),
    mapsUrl: g.googleMapsUri ?? mapsUrlFor({ coords, name: g.displayName.text }),
    resolved: coords !== null,
    source: 'google',
  };
  if (attributions.some((a) => a.length > 0)) {
    out.photoAttributions = attributions;
    out.photoCredits = attributions.map((a) => a[0]?.uri ?? a[0]?.name ?? '');
  }
  if (g.websiteUri) out.website = g.websiteUri;
  return out;
}

// ---------- provider ----------

/** `{ kind: 'key' }`: API key in X-Goog-Api-Key. `{ kind: 'oauth' }`: Bearer token + billing project header. */
export type GoogleAuth =
  | { kind: 'key'; apiKey: string }
  | {
      kind: 'oauth';
      /** Returns a current access token, or null when the user is not (or no longer) signed in. May re-prompt. */
      getToken: () => Promise<string | null>;
      /** Billing/quota project id sent as X-Goog-User-Project. */
      projectId: string;
    };

export interface GoogleOptions extends ProviderDeps {
  auth?: GoogleAuth;
  /** Legacy shape, equivalent to `auth: { kind: 'key', apiKey }`. */
  apiKey?: string | undefined;
  /** Hard cap on upstream requests per UTC day (key mode only, default 500). */
  dailyCap?: number;
  /** Max upstream requests this provider instance may send (default 300 with OAuth; unlimited for legacy key mode). */
  budget?: number;
  /** BCP-47 language for displayName / address (default: Google's choice). */
  languageCode?: string;
}

/** Errors that make every further Google request pointless (the overlay falls back wholesale). */
export const GOOGLE_FATAL_CODES: ReadonlySet<string> = new Set(['google_auth', 'google_forbidden', 'quota_exhausted', 'session_budget']);

/** Strip anything token- or key-shaped from text that may end up in an error message. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const s of secrets) if (s.length >= 8) out = out.split(s).join('[redacted]');
  return out
    .replace(/ya29\.[\w.-]+/g, '[redacted]')
    .replace(/Bearer\s+[\w.~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/AIza[\w-]{20,}/g, '[redacted]')
    .slice(0, 300);
}

export class GooglePlacesProvider implements PlacesProvider {
  readonly mock = false;
  readonly capabilities = { ratings: true, price: true, popularTimes: false, photos: true } as const;

  private f: typeof fetch;
  private cache: KeyValueCache;
  private auth: GoogleAuth | undefined;
  private budget: number;
  private used = 0;
  private inflight = new Map<string, Promise<unknown>>();
  /** photo name -> attributions, filled from search results (session memory only). */
  private credits = new Map<string, { name: string; uri?: string }[]>();

  constructor(private opts: GoogleOptions) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
    this.auth = opts.auth ?? (opts.apiKey ? { kind: 'key', apiKey: opts.apiKey } : undefined);
    this.budget = opts.budget ?? (this.auth?.kind === 'oauth' ? DEFAULT_SESSION_BUDGET : Infinity);
  }

  /** Upstream requests sent so far / still allowed (diagnostics for the UI). */
  get requestsUsed(): number {
    return this.used;
  }
  get requestsLeft(): number {
    return Math.max(0, this.budget - this.used);
  }

  private requireAuth(): GoogleAuth {
    if (!this.auth || (this.auth.kind === 'key' && !this.auth.apiKey)) {
      throw new ProviderError(503, 'places_unconfigured', 'Places provider is not configured');
    }
    return this.auth;
  }

  /** Best-effort (non-atomic) daily request counter, key mode only. */
  private async bumpDaily(): Promise<number> {
    const k = `gcap:${new Date().toISOString().slice(0, 10)}`;
    const n = (Number(await this.cache.get(k)) || 0) + 1;
    await this.cache.put(k, String(n), 2 * DAY);
    return n;
  }

  private async authHeaders(auth: GoogleAuth): Promise<{ headers: Record<string, string>; secret: string }> {
    if (auth.kind === 'key') return { headers: { 'X-Goog-Api-Key': auth.apiKey }, secret: auth.apiKey };
    let token: string | null = null;
    try {
      token = await auth.getToken();
    } catch {
      token = null;
    }
    // reject empty / header-injection-shaped values before they reach fetch
    if (!token || /[\s\r\n]/.test(token)) throw new ProviderError(401, 'google_auth', 'Google sign-in is missing or expired');
    return { headers: { Authorization: `Bearer ${token}`, 'X-Goog-User-Project': auth.projectId }, secret: token };
  }

  /** Counts one upstream request against the session budget. */
  private spend(): void {
    if (this.used >= this.budget) {
      throw new ProviderError(429, 'session_budget', `Google lookup budget for this session (${this.budget} requests) is used up`);
    }
    this.used++;
  }

  /**
   * One Google call: auth headers, session budget (+ daily cap for keys), retry once on 401 with OAuth (getToken() is
   * asked again so the app can re-prompt), error mapping. Tokens/keys are only ever sent as headers and are redacted
   * from every message. 404 is returned to the caller.
   */
  private async gfetch(path: string, init: { method: 'GET' | 'POST'; body?: string; fieldMask?: string }): Promise<Response> {
    const auth = this.requireAuth();
    if (auth.kind === 'key' && this.opts.dailyCap !== undefined) {
      const cap = Number.isFinite(this.opts.dailyCap) ? this.opts.dailyCap : 500;
      if ((await this.bumpDaily()) > cap) {
        throw new ProviderError(429, 'quota_exhausted', 'Daily places lookup budget reached; try again tomorrow');
      }
    } else if (auth.kind === 'key' && (await this.bumpDaily()) > 500) {
      throw new ProviderError(429, 'quota_exhausted', 'Daily places lookup budget reached; try again tomorrow');
    }
    for (let attempt = 0; ; attempt++) {
      const { headers, secret } = await this.authHeaders(auth);
      this.spend();
      if (init.body !== undefined) headers['Content-Type'] = 'application/json';
      if (init.fieldMask) headers['X-Goog-FieldMask'] = init.fieldMask;
      let res: Response;
      try {
        res = await this.f(`${BASE}${path}`, { method: init.method, ...(init.body !== undefined ? { body: init.body } : {}), headers });
      } catch {
        throw new ProviderError(502, 'upstream_error', 'Places service is unreachable');
      }
      if (res.status === 401 && auth.kind === 'oauth' && attempt === 0) continue;
      return this.checked(res, secret);
    }
  }

  private async checked(res: Response, secret: string): Promise<Response> {
    if (res.ok || res.status === 404) return res;
    let gstatus = '';
    let gmsg = '';
    try {
      const body = (await res.json()) as { error?: { status?: string; message?: string } };
      gstatus = body.error?.status ?? '';
      gmsg = redact(body.error?.message ?? '', [secret]);
    } catch {
      /* no JSON body */
    }
    if (res.status === 401) throw new ProviderError(401, 'google_auth', 'Google sign-in is missing or expired');
    const forbidden =
      res.status === 403 ||
      gstatus === 'PERMISSION_DENIED' ||
      gstatus === 'FAILED_PRECONDITION' ||
      (res.status === 400 && /billing|not enabled|has not been used|disabled/i.test(gmsg));
    if (forbidden) {
      throw new ProviderError(403, 'google_forbidden', gmsg ? `Google refused the request: ${gmsg}` : 'Google refused the request (permission, API disabled or billing)');
    }
    if (res.status === 429 || gstatus === 'RESOURCE_EXHAUSTED') {
      throw new ProviderError(429, 'quota_exhausted', 'Google Places quota exceeded');
    }
    throw new ProviderError(502, 'upstream_error', `Places service returned HTTP ${res.status}`);
  }

  /**
   * Session cache + in-flight dedupe. Misses (null) are cached too: a failed match must not be paid for twice.
   * Errors are never cached. Keys never contain tokens or keys.
   */
  private async session<T>(key: string, ttlSec: number, fn: () => Promise<T>): Promise<T> {
    const hit = await this.cache.get(key);
    if (hit !== null) {
      try {
        return (JSON.parse(hit) as { v: T }).v;
      } catch {
        /* corrupt entry: refetch */
      }
    }
    const running = this.inflight.get(key);
    if (running) return running as Promise<T>;
    const p = (async () => {
      const v = await fn();
      await this.cache.put(key, JSON.stringify({ v }), ttlSec);
      return v;
    })();
    this.inflight.set(key, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(key);
    }
  }

  private parse(g: GPlace): PlaceDetails | null {
    const p = parseGooglePlace(g);
    if (p?.photoAttributions) p.photos.forEach((n, i) => this.credits.set(n, p.photoAttributions?.[i] ?? []));
    return p;
  }

  private async remember(p: PlaceDetails): Promise<void> {
    await this.cache.put(`g:place:${p.placeId}`, JSON.stringify({ v: p }), GOOGLE_SESSION_TTL);
  }

  /** Saved place -> PlaceDetails (placeId: Place Details; name (+coords): Text Search + match). Null when unsure. */
  async details(ref: PlaceRef): Promise<PlaceDetails | null> {
    if (ref.placeId) {
      if (!/^[\w-]{5,200}$/.test(ref.placeId)) return null;
      const id = ref.placeId;
      return this.session<PlaceDetails | null>(`g:place:${id}`, GOOGLE_SESSION_TTL, async () => {
        const res = await this.gfetch(`/places/${id}`, { method: 'GET', fieldMask: DETAIL_MASK });
        if (res.status === 404) return null;
        const p = this.parse((await res.json()) as GPlace);
        return p ? { ...p, matchConfidence: 1 } : null;
      });
    }
    const name = ref.name?.trim();
    if (!name) return null; // cid / ftid alone cannot be resolved with Places API (New)
    const hasPos = typeof ref.lat === 'number' && typeof ref.lng === 'number';
    const refKey = `g:ref:${await sha256Hex(
      JSON.stringify([name, ref.cid ?? null, hasPos ? coordKey(ref.lat as number, 4) : null, hasPos ? coordKey(ref.lng as number, 4) : null, ref.countryCode ?? null]),
    )}`;
    return this.session<PlaceDetails | null>(refKey, GOOGLE_SESSION_TTL, async () => {
      const body: Record<string, unknown> = { textQuery: name, pageSize: 3 };
      if (this.opts.languageCode) body.languageCode = this.opts.languageCode;
      if (hasPos) {
        body.locationBias = { circle: { center: { latitude: ref.lat, longitude: ref.lng }, radius: 300 } };
      } else if (ref.countryCode && /^[A-Za-z]{2}$/.test(ref.countryCode)) {
        body.regionCode = ref.countryCode.toUpperCase(); // nearest thing to a country bias
      }
      const res = await this.gfetch('/places:searchText', { method: 'POST', body: JSON.stringify(body), fieldMask: LIST_MASK });
      const list = ((await res.json()) as { places?: GPlace[] }).places ?? [];
      const cands = list.flatMap((g) => {
        const p = this.parse(g);
        return p ? [p] : [];
      });
      const m = pickGoogleMatch({ name, ...(hasPos ? { at: { lat: ref.lat as number, lng: ref.lng as number } } : {}), ...(ref.cid ? { cid: ref.cid } : {}) }, cands);
      if (!m) return null;
      const place = { ...m.place, matchConfidence: m.confidence };
      await this.remember(place);
      return place;
    });
  }

  /**
   * Many saved places, a few at a time. Per-ref soft failures give null; fatal ones (auth, forbidden, quota,
   * budget) abort the batch and are rethrown so a fallback layer can take over.
   */
  async detailsBatch(refs: readonly PlaceRef[], opts: BatchOptions = {}): Promise<(PlaceDetails | null)[]> {
    const out: (PlaceDetails | null)[] = refs.map(() => null);
    let next = 0;
    let done = 0;
    let fatal: unknown = null;
    const worker = async (): Promise<void> => {
      while (fatal === null && !opts.signal?.aborted) {
        const i = next++;
        if (i >= refs.length) return;
        try {
          out[i] = await this.details(refs[i] as PlaceRef);
        } catch (e) {
          if (e instanceof ProviderError && GOOGLE_FATAL_CODES.has(e.code)) fatal = e;
        }
        opts.onProgress?.(++done, refs.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, refs.length) }, worker));
    if (fatal !== null) throw fatal;
    return out;
  }

  async nearby(q: NearbyQuery): Promise<PlaceDetails[]> {
    const want = new Set<Category>(q.categories && q.categories.length > 0 ? q.categories : DEFAULT_NEARBY);
    const radius = Math.min(50000, Math.max(50, Math.round(q.radiusM / 50) * 50));
    const groups = NEARBY_GROUPS.map((g) => g.filter((c) => want.has(c))).filter((g) => g.length > 0);
    const runs = await Promise.allSettled(
      groups.map(async (cats) => {
        const types = [...new Set(cats.flatMap((c) => NEARBY_TYPES[c]))].slice(0, 50);
        const key = `g:nearby:${await sha256Hex(`${coordKey(q.lat, 3)}|${coordKey(q.lng, 3)}|${radius}|${types.join(',')}`)}`;
        return this.session<PlaceDetails[]>(key, GOOGLE_SESSION_TTL, async () => {
          const res = await this.gfetch('/places:searchNearby', {
            method: 'POST',
            body: JSON.stringify({
              includedTypes: types,
              maxResultCount: 20,
              rankPreference: 'POPULARITY',
              ...(this.opts.languageCode ? { languageCode: this.opts.languageCode } : {}),
              locationRestriction: { circle: { center: { latitude: q.lat, longitude: q.lng }, radius } },
            }),
            fieldMask: LIST_MASK,
          });
          const list = ((await res.json()) as { places?: GPlace[] }).places ?? [];
          const parsed = list.flatMap((g) => {
            if (g.businessStatus === 'CLOSED_PERMANENTLY') return [];
            const p = this.parse(g);
            return p ? [p] : [];
          });
          await Promise.all(parsed.map((p) => this.remember(p)));
          return parsed;
        });
      }),
    );
    const ok = runs.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    if (ok.length === 0) {
      const bad = runs.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (bad) throw bad.reason;
    }
    const seen = new Set<string>();
    const all = ok.flat().filter((p) => (seen.has(p.placeId) ? false : (seen.add(p.placeId), true)));
    const m = { ...q, categories: [...want] };
    return all.filter((p) => matchesFilters(p, m)).slice(0, q.limit ?? 60);
  }

  /**
   * `photos[]` entry (photo resource name) -> loadable image URL (a googleusercontent URI) plus the attributions that
   * must be shown with it. Uses `skipHttpRedirect=true` so the auth headers never need to reach the image host.
   * Cached for the session only (names/URIs must not be persisted). Null when the photo is gone or the name is bad.
   */
  async resolvePhoto(photoName: string, maxWidthPx: number): Promise<ResolvedPhoto | null> {
    const name = decodePhotoRef(photoName);
    if (!name) return null;
    const w = Math.min(4800, Math.max(1, Math.round(maxWidthPx) || 800));
    return this.session<ResolvedPhoto | null>(`g:photo:${name}:${w}`, GOOGLE_SESSION_TTL, async () => {
      const res = await this.gfetch(`/${name}/media?maxWidthPx=${w}&skipHttpRedirect=true`, { method: 'GET' });
      if (res.status === 404) return null;
      const j = (await res.json()) as { photoUri?: string };
      if (!j.photoUri || !/^https:\/\//.test(j.photoUri)) return null;
      return { url: j.photoUri, credits: this.credits.get(name) ?? [] };
    });
  }

  /** Bytes of a photo (worker/key use). Resolves the URI first, then fetches the image without auth headers. */
  async photo(ref: string, maxWidth: number): Promise<Response> {
    const r = await this.resolvePhoto(ref, maxWidth);
    if (!r) throw new ProviderError(404, 'not_found', 'Photo not found');
    let img: Response;
    try {
      img = await this.f(r.url);
    } catch {
      throw new ProviderError(502, 'upstream_error', 'Photo host is unreachable');
    }
    if (!img.ok) throw new ProviderError(502, 'upstream_error', `Photo host returned HTTP ${img.status}`);
    return new Response(img.body, {
      headers: { 'Content-Type': img.headers.get('Content-Type') ?? 'image/jpeg', 'Cache-Control': 'private, max-age=3600' },
    });
  }
}
