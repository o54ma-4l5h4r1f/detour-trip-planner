import type { Category, PhotoMeta, WeeklyHours } from '@detour/shared';
import type { FallbackOptions, FallbackResult, PhotoItem } from '../photos';
import type { PlaceDetails, PlaceRef, PlacesCapabilities } from '@detour/shared/src/api';

export type { PlaceDetails, PlaceRef, PlacesCapabilities };

export interface NearbyQuery {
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

/** A loadable image plus the attributions that must be displayed with it (Google Place Photos terms). */
export interface ResolvedPhoto {
  url: string;
  credits: { name: string; uri?: string }[];
}

export interface PlacesProvider {
  /** True for providers that fabricate data. */
  readonly mock: boolean;
  /** Which data the provider can supply (ratings, price, ...). The UI hides controls for missing ones. */
  readonly capabilities: PlacesCapabilities;
  details(ref: PlaceRef): Promise<PlaceDetails | null>;
  nearby(q: NearbyQuery): Promise<PlaceDetails[]>;
  photo(ref: string, maxWidth: number): Promise<Response>;
  /** Providers that can render photos locally return an inline data URL (static sites need no photo endpoint). */
  photoDataUrl?(ref: string, maxWidth: number): string;
  /** Directly loadable image URL for a `photos[]` entry at the requested width (mock: data URL). */
  photoUrl?(ref: string, maxWidth: number): string;
  /**
   * Providers whose photos need authenticated resolution (Google with OAuth: no key in a URL) turn a `photos[]` entry
   * into a loadable URL here. Providers that return direct URLs may omit it.
   */
  /** Aerial view of a spot (Esri tile), no lookup involved. */
  aerialPhoto?(item: Pick<PhotoItem, 'id' | 'lat' | 'lng'>): Promise<PhotoMeta>;
  fallbackPhotos?(item: PhotoItem, opts?: FallbackOptions): Promise<FallbackResult>;
  resolvePhoto?(photoName: string, maxWidthPx: number): Promise<ResolvedPhoto | null>;
}

export const INDOOR_CATEGORIES: ReadonlySet<Category> = new Set([
  'food',
  'cafe',
  'culture',
  'shopping',
  'stay',
]);
export const isIndoor = (c: Category): boolean => INDOOR_CATEGORIES.has(c);

/** True when the place is open past 21:00 on at least one weekday. */
export function opensAfter21(hours: WeeklyHours | null): boolean {
  return !!hours && hours.some((day) => day.some((i) => i.close > 21 * 60));
}

/** Apply the shared nearby filters (everything except radius/limit). */
export function matchesFilters(p: PlaceDetails, q: NearbyQuery): boolean {
  if (q.categories && q.categories.length > 0 && !q.categories.includes(p.category)) return false;
  if (q.minRating !== undefined && (p.rating ?? 0) < q.minRating) return false;
  if (q.minRatings !== undefined && (p.ratingCount ?? 0) < q.minRatings) return false;
  if (q.maxPrice !== undefined && p.priceLevel !== null && p.priceLevel > q.maxPrice) return false;
  if (q.openAfter21 && !opensAfter21(p.hours)) return false;
  return true;
}
