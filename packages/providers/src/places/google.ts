/**
 * Places API (New) provider.
 * NOT TESTED AGAINST THE REAL API (no key yet): only the pure mapping/parsing
 * functions are unit-tested with hand-written payloads.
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
  cached,
  coordKey,
  DAY,
  HOUR,
  ProviderError,
  resolveDeps,
  sha256Hex,
  type KeyValueCache,
  type ProviderDeps,
} from '../core';
import {
  isIndoor,
  matchesFilters,
  type NearbyQuery,
  type PlaceDetails,
  type PlaceRef,
  type PlacesProvider,
} from './types';

const BASE = 'https://places.googleapis.com/v1';

/** Only the fields PlaceDetails needs (keeps the SKU as low as possible). */
const PLACE_FIELDS = [
  'id',
  'displayName',
  'formattedAddress',
  'location',
  'types',
  'primaryType',
  'rating',
  'userRatingCount',
  'priceLevel',
  'regularOpeningHours',
  'photos',
  'googleMapsUri',
];
const DETAIL_MASK = PLACE_FIELDS.join(',');
const LIST_MASK = PLACE_FIELDS.map((f) => `places.${f}`).join(',');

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
  beach: 'water', marina: 'water', lake: 'water', river: 'water', waterfall: 'water', harbor: 'water',
  // nature
  park: 'nature', national_park: 'nature', state_park: 'nature', hiking_area: 'nature', botanical_garden: 'nature',
  garden: 'nature', nature_reserve: 'nature', campground: 'nature', picnic_ground: 'nature', dog_park: 'nature',
  natural_feature: 'nature', woods: 'nature', city_park: 'nature',
  // culture
  museum: 'culture', art_gallery: 'culture', art_museum: 'culture', history_museum: 'culture', church: 'culture',
  hindu_temple: 'culture', mosque: 'culture', synagogue: 'culture', place_of_worship: 'culture',
  cultural_landmark: 'culture', historical_landmark: 'culture', historical_place: 'culture', monument: 'culture',
  castle: 'culture', performing_arts_theater: 'culture', concert_hall: 'culture', opera_house: 'culture',
  cultural_center: 'culture', library: 'culture', sculpture: 'culture', auditorium: 'culture',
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

/** Google types to request for a category (searchNearby includedTypes). */
export const CATEGORY_TYPES: Record<Category, string[]> = {
  food: ['restaurant'],
  cafe: ['cafe', 'coffee_shop', 'bakery'],
  viewpoint: ['observation_deck', 'tourist_attraction'],
  nature: ['park', 'national_park', 'hiking_area', 'botanical_garden'],
  water: ['beach', 'marina'],
  culture: ['museum', 'art_gallery', 'historical_landmark', 'church', 'cultural_landmark'],
  shopping: ['shopping_mall', 'market', 'department_store'],
  activity: ['amusement_park', 'aquarium', 'zoo', 'spa'],
  transport: ['transit_station', 'train_station', 'airport'],
  stay: ['lodging'],
  other: ['tourist_attraction'],
};

// ---------- parsing ----------

interface GPoint { day?: number; hour?: number; minute?: number }
export interface GPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  types?: string[];
  primaryType?: string;
  rating?: number;
  userRatingCount?: number;
  priceLevel?: string;
  regularOpeningHours?: { periods?: { open?: GPoint; close?: GPoint }[] };
  photos?: { name?: string }[];
  googleMapsUri?: string;
}

const PRICE_LEVELS: Record<string, number> = {
  PRICE_LEVEL_FREE: 0,
  PRICE_LEVEL_INEXPENSIVE: 1,
  PRICE_LEVEL_MODERATE: 2,
  PRICE_LEVEL_EXPENSIVE: 3,
  PRICE_LEVEL_VERY_EXPENSIVE: 4,
};

/** Google periods use day 0 = Sunday, same as WeeklyHours. */
export function parseHours(h: GPlace['regularOpeningHours']): WeeklyHours | null {
  const periods = h?.periods;
  if (!periods || periods.length === 0) return null;
  const week: HoursInterval[][] = [[], [], [], [], [], [], []];
  for (const p of periods) {
    const o = p.open;
    if (!o || typeof o.day !== 'number' || o.day < 0 || o.day > 6) continue;
    const open = (o.hour ?? 0) * 60 + (o.minute ?? 0);
    if (!p.close) {
      // Always open: a single open period at Sunday 00:00 without close.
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

const photoRef = (name: string): string => base64url(new TextEncoder().encode(name));
export function decodePhotoRef(ref: string): string | null {
  try {
    const b64 = ref.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    const name = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    return /^places\/[\w-]+\/photos\/[\w-]+$/.test(name) ? name : null;
  } catch {
    return null;
  }
}

export function parseGooglePlace(g: GPlace): PlaceDetails | null {
  if (!g.id || !g.displayName?.text) return null;
  const types = [...(g.primaryType ? [g.primaryType] : []), ...(g.types ?? [])];
  const category = typesToCategory(types);
  const lat = g.location?.latitude;
  const lng = g.location?.longitude;
  const coords = typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;
  return {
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
    photos: (g.photos ?? []).flatMap((p) => (p.name ? [photoRef(p.name)] : [])),
    indoor: isIndoor(category),
    mapsUrl: g.googleMapsUri ?? mapsUrlFor({ coords, name: g.displayName.text }),
    resolved: coords !== null,
  };
}

// ---------- provider ----------

export interface GoogleOptions extends ProviderDeps {
  apiKey: string | undefined;
  /** Hard cap on upstream requests per UTC day (default 500). */
  dailyCap?: number;
}

export class GooglePlacesProvider implements PlacesProvider {
  readonly mock = false;
  readonly capabilities = { ratings: true, price: true, popularTimes: false, photos: true } as const;

  private f: typeof fetch;
  private cache: KeyValueCache;

  constructor(private opts: GoogleOptions) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
  }

  private get key(): string {
    if (!this.opts.apiKey) {
      throw new ProviderError(503, 'places_unconfigured', 'Places provider is not configured');
    }
    return this.opts.apiKey;
  }

  /** Best-effort (non-atomic) daily request counter. */
  private async bumpDaily(): Promise<number> {
    const k = `gcap:${new Date().toISOString().slice(0, 10)}`;
    const n = (Number(await this.cache.get(k)) || 0) + 1;
    await this.cache.put(k, String(n), 2 * DAY);
    return n;
  }

  /** Counts against the daily cap, then calls Google. The key is only ever sent as a header. */
  private async gfetch(path: string, init: RequestInit & { fieldMask?: string }): Promise<Response> {
    const key = this.key;
    const cap = this.opts.dailyCap ?? 500;
    if ((await this.bumpDaily()) > (Number.isFinite(cap) ? cap : 500)) {
      throw new ProviderError(429, 'quota_exhausted', 'Daily places lookup budget reached; try again tomorrow');
    }
    const headers: Record<string, string> = { 'X-Goog-Api-Key': key, 'Content-Type': 'application/json' };
    if (init.fieldMask) headers['X-Goog-FieldMask'] = init.fieldMask;
    let res: Response;
    try {
      res = await this.f(`${BASE}${path}`, { method: init.method, body: init.body, headers });
    } catch {
      throw new ProviderError(502, 'upstream_error', 'Places service is unreachable');
    }
    if (res.status === 404) return res;
    if (!res.ok) throw new ProviderError(502, 'upstream_error', `Places service returned HTTP ${res.status}`);
    return res;
  }

  private async rememberPlace(p: PlaceDetails): Promise<void> {
    await this.cache.put(`g:place:${p.placeId}`, JSON.stringify(p), 30 * DAY);
  }

  async details(ref: PlaceRef): Promise<PlaceDetails | null> {
    if (ref.placeId) {
      if (!/^[\w-]{5,200}$/.test(ref.placeId)) return null;
      const id = ref.placeId;
      const hit = await cached<PlaceDetails | null>(this.cache, `g:place:${id}`, 30 * DAY, async () => {
        const res = await this.gfetch(`/places/${id}`, { method: 'GET', fieldMask: DETAIL_MASK });
        if (res.status === 404) return null;
        return parseGooglePlace((await res.json()) as GPlace);
      });
      return hit;
    }
    if (!ref.name) return null; // cid / ftid alone cannot be resolved with Places API (New)
    const refKey = `g:ref:${await sha256Hex(JSON.stringify([ref.name, ref.cid, ref.lat && coordKey(ref.lat, 4), ref.lng && coordKey(ref.lng, 4)]))}`;
    return cached<PlaceDetails | null>(this.cache, refKey, 30 * DAY, async () => {
      const body: Record<string, unknown> = { textQuery: ref.name, maxResultCount: 5 };
      if (typeof ref.lat === 'number' && typeof ref.lng === 'number') {
        body.locationBias = { circle: { center: { latitude: ref.lat, longitude: ref.lng }, radius: 1000 } };
      }
      const res = await this.gfetch('/places:searchText', {
        method: 'POST',
        body: JSON.stringify(body),
        fieldMask: LIST_MASK,
      });
      const list = ((await res.json()) as { places?: GPlace[] }).places ?? [];
      const pick = (ref.cid && list.find((g) => g.googleMapsUri?.includes(`cid=${ref.cid}`))) || list[0];
      const parsed = pick ? parseGooglePlace(pick) : null;
      if (parsed) await this.rememberPlace(parsed);
      return parsed;
    });
  }

  async nearby(q: NearbyQuery): Promise<PlaceDetails[]> {
    const cats = q.categories && q.categories.length > 0 ? [...new Set(q.categories)].sort() : [];
    const radius = Math.min(50000, Math.max(50, Math.round(q.radiusM / 50) * 50));
    const key = `g:nearby:${await sha256Hex(`${coordKey(q.lat, 3)}|${coordKey(q.lng, 3)}|${radius}|${cats.join(',')}`)}`;
    const all = await cached<PlaceDetails[]>(this.cache, key, 24 * HOUR, async () => {
      const body: Record<string, unknown> = {
        maxResultCount: 20,
        rankPreference: 'POPULARITY',
        locationRestriction: { circle: { center: { latitude: q.lat, longitude: q.lng }, radius } },
      };
      if (cats.length > 0) body.includedTypes = [...new Set(cats.flatMap((c) => CATEGORY_TYPES[c]))].slice(0, 50);
      const res = await this.gfetch('/places:searchNearby', {
        method: 'POST',
        body: JSON.stringify(body),
        fieldMask: LIST_MASK,
      });
      const list = ((await res.json()) as { places?: GPlace[] }).places ?? [];
      const parsed = list.flatMap((g) => {
        const p = parseGooglePlace(g);
        return p ? [p] : [];
      });
      await Promise.all(parsed.map((p) => this.rememberPlace(p)));
      return parsed;
    });
    return all.filter((p) => matchesFilters(p, q)).slice(0, q.limit ?? 30);
  }

  async photo(ref: string, maxWidth: number): Promise<Response> {
    const name = decodePhotoRef(ref);
    if (!name) throw new ProviderError(404, 'not_found', 'Unknown photo reference');
    const res = await this.gfetch(`/${name}/media?maxWidthPx=${Math.round(maxWidth)}`, { method: 'GET' });
    if (res.status === 404) throw new ProviderError(404, 'not_found', 'Photo not found');
    return new Response(res.body, {
      headers: {
        'Content-Type': res.headers.get('Content-Type') ?? 'image/jpeg',
        'Cache-Control': 'public, max-age=604800',
      },
    });
  }
}
