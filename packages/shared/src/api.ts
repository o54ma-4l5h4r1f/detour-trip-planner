/**
 * Request / response types for the Detour worker API (all JSON, all under /api).
 * Errors on any endpoint: `ApiErrorBody` with a 4xx (bad input), 429 (rate/quota), 502 (upstream), 503 (unconfigured).
 */
import type { Category, LatLng, Mode, PhotoMeta, WeeklyHours } from './index';

export interface ApiErrorBody {
  error: { code: string; message: string };
}

// ───────────── POST /api/matrix ─────────────

export interface MatrixNode extends LatLng {
  id: string;
}
export interface MatrixRequest {
  /** 1..60 nodes. */
  nodes: MatrixNode[];
}
/**
 * Same shape as TravelMatrix, but JSON cannot carry Infinity: an unreachable
 * pair is `null`. The client must map `null` -> Infinity.
 * 503 `routing_unconfigured` means "use straight-line estimates".
 */
export interface MatrixResponse {
  ids: string[];
  walkSec: (number | null)[][];
  driveSec: (number | null)[][];
  walkM: (number | null)[][];
  driveM: (number | null)[][];
}

// ───────────── POST /api/route ─────────────

export type LatLngTuple = [number, number];
export interface RouteRequest {
  mode: Mode;
  /** 2..25 points as [lat, lng]. */
  points: LatLngTuple[];
}
export interface RouteLeg {
  durationSec: number;
  distanceM: number;
}
export interface RouteResponse {
  durationSec: number;
  distanceM: number;
  /** Polyline as [lat, lng]. */
  geometry: LatLngTuple[];
  legs: RouteLeg[];
}

// ───────────── Geocoding ─────────────

export interface ReverseGeocode {
  city?: string;
  region?: string;
  country?: string;
  /** Upper case ISO 3166-1 alpha-2. */
  countryCode?: string;
}
/** GET /api/geocode/reverse?lat&lng -> ReverseGeocode */
export interface ReverseBatchRequest {
  /** <= 200 points. */
  points: MatrixNode[];
}
export interface ReverseBatchResponse {
  results: Record<string, ReverseGeocode>;
  /** Ids not resolved yet (rate limited upstream); ask again later. */
  pending: string[];
}

// ───────────── GET /api/weather?lat&lng&start&days ─────────────

export interface WeatherDay {
  date: string;
  tMaxC: number;
  tMinC: number;
  precipMm: number;
  precipProb?: number;
  /** WMO weather code. */
  code: number;
  source: 'forecast' | 'normal';
}
export interface WeatherResponse {
  days: WeatherDay[];
}

// ───────────── GET /api/fx?base=USD ─────────────

export interface FxResponse {
  base: string;
  date: string;
  rates: Record<string, number>;
}

// ───────────── Share ─────────────

/** POST /api/share body: any JSON object (<= 512 KB). */
export type ShareRequest = Record<string, unknown>;
export interface ShareResponse {
  id: string;
  /** ISO timestamp. */
  expiresAt: string;
}
/** GET /api/share/:id -> the stored object, or 404. */

// ───────────── Places ─────────────

export interface PlaceRef {
  cid?: string;
  ftid?: string;
  placeId?: string;
  name?: string;
  lat?: number;
  lng?: number;
  /** Upper case ISO 3166-1 alpha-2 when known; lets name-only lookups bias towards a country. */
  countryCode?: string;
  /** Name-only lookups: search these countries first (ISO alpha-2), then worldwide. */
  bias?: { countryCodes?: string[] };
}

export interface PlaceDetails {
  placeId: string;
  name: string;
  address: string;
  /** null when the provider cannot resolve coordinates (mock without lat/lng). */
  coords: LatLng | null;
  category: Category;
  providerTypes: string[];
  rating: number | null;
  ratingCount: number | null;
  /** 0..4 */
  priceLevel: number | null;
  hours: WeeklyHours | null;
  visitMinutes: number;
  /** 7 (Sun..Sat) x 24 values, 0..100. */
  popularTimes?: number[][];
  /** Opaque refs: `/api/photo/<encodeURIComponent(ref)>?w=`. */
  photos: string[];
  indoor: boolean;
  mapsUrl: string;
  /** false when the provider could not locate the place. */
  resolved: boolean;
  /** true on every payload produced by the mock provider. */
  mock?: true;
  /** Where the data came from. */
  source?: 'osm' | 'google' | 'mock' | 'wikidata' | 'wikipedia';
  website?: string;
  phone?: string;
  /** Wikidata item id, e.g. "Q12506". */
  wikidata?: string;
  /** OSM-style "lang:Article title". */
  wikipedia?: string;
  /** Wikimedia Commons file ("File:X.jpg") or category ("Category:X") named by the OSM tags. */
  commons?: string;
  /** Attribution pages (Commons file pages), parallel to `photos`. */
  photoCredits?: string[];
  /** Provenance, licence and attribution per photo (parallel to `photos`); see PhotoMeta. */
  photoMeta?: PhotoMeta[];
  /** Structured author attributions per photo (parallel to `photos`); must be shown with Google photos. */
  photoAttributions?: { name: string; uri?: string }[][];
  /** Upper case ISO 3166-1 alpha-2, when the provider knows it. */
  countryCode?: string;
  /** 0..100 notability heuristic from public tags (NOT a rating). Providers without ratings only. */
  popularity?: number;
  /** 0..1 confidence that the matched object is the requested place. */
  matchConfidence?: number;
}

/** What a places provider can actually supply; the UI hides controls for missing capabilities. */
export interface PlacesCapabilities {
  ratings: boolean;
  price: boolean;
  popularTimes: boolean;
  photos: boolean;
}

/** POST /api/places/details */
export type PlaceDetailsRequest = PlaceRef;
export interface PlaceDetailsResponse {
  place: PlaceDetails | null;
  mock?: true;
}
/** POST /api/places/details-batch (<= 50 refs) */
export interface PlaceDetailsBatchRequest {
  refs: PlaceRef[];
}
export interface PlaceDetailsBatchResponse {
  /** Same order and length as `refs`. */
  places: (PlaceDetails | null)[];
  mock?: true;
}
/** POST /api/places/nearby */
export interface PlacesNearbyRequest {
  lat: number;
  lng: number;
  radiusM: number;
  categories?: Category[];
  minRating?: number;
  minRatings?: number;
  maxPrice?: number;
  openAfter21?: boolean;
  limit?: number;
}
export interface PlacesNearbyResponse {
  places: PlaceDetails[];
  mock?: true;
}
/** GET /api/photo/:ref?w=<px> -> image bytes (SVG for the mock provider). */
