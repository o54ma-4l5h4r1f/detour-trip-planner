import type { PlaceDetails, PlacesCapabilities } from '@detour/providers';
import type { Place, WeeklyHours } from '@detour/shared';

export const OSM_CAPS: PlacesCapabilities = { ratings: false, price: false, popularTimes: false, photos: true };
export const FULL_CAPS: PlacesCapabilities = { ratings: true, price: true, popularTimes: true, photos: true };
export const CENTER = { lat: 41.0, lng: 29.0 };

/** ~111 m per 0.001 degree of latitude. */
export const at = (dLatKm: number, dLngKm = 0) => ({ lat: CENTER.lat + dLatKm / 111, lng: CENTER.lng + dLngKm / (111 * Math.cos((CENTER.lat * Math.PI) / 180)) });

let n = 0;
export function det(o: Partial<PlaceDetails> & { name: string }): PlaceDetails {
  const id = o.placeId ?? `osm:node/${++n}`;
  return {
    placeId: id,
    address: '',
    coords: at(0.5),
    category: 'culture',
    providerTypes: [],
    rating: null,
    ratingCount: null,
    priceLevel: null,
    hours: null,
    visitMinutes: 60,
    photos: [],
    indoor: false,
    mapsUrl: 'https://www.google.com/maps/search/?api=1&query=0,0',
    resolved: true,
    source: 'osm',
    popularity: 30,
    ...o,
  };
}

export function saved(o: Partial<Place> & { id: string; name: string }): Place {
  return {
    coords: at(0.2),
    coordsSource: 'export',
    mapsUrl: 'https://www.google.com/maps/?cid=1',
    category: 'culture',
    categorySource: 'guess',
    mustSee: false,
    source: 'import',
    ...o,
  };
}

export const hours = (open: number, close: number): WeeklyHours => Array.from({ length: 7 }, () => [{ open, close }]) as WeeklyHours;
