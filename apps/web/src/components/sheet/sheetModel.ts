import { CATEGORY_LABEL, type Category, type LatLng, type Place, type WeeklyHours } from '@detour/shared';
import { isGooglePhotoName, isIndoor, type PlaceDetails } from '@detour/providers';
import { googleSession } from '../../services/google/session';
import { safeHttpUrl } from '../../lib/safeUrl';
import { seedOfCandidate, type PhotoSeed } from '../../services/places';

/** What the detail sheet shows: a nearby result or a saved/added place, in one shape. */
export interface SheetData {
  id: string;
  name: string;
  category: Category;
  coords: LatLng;
  address: string;
  rating: number | null;
  ratingCount: number | null;
  /** 0..100 public notability (not a rating). */
  popularity: number | null;
  priceLevel: number | null;
  hours: WeeklyHours | null;
  visitMinutes: number;
  indoor: boolean;
  mustSee: boolean;
  /** Part of the trip (imported or added). */
  saved: boolean;
  /** Added from Discover (can be removed again). */
  added: boolean;
  /** Imported from the saved list. */
  fromList: boolean;
  mapsUrl: string;
  website?: string;
  wikipedia?: string;
  popularTimes?: number[][];
  photo: PhotoSeed;
  lists?: string[];
  note?: string;
  /** Saved places carry no Wikimedia ids: ask the provider by name and position. */
  photoByDetails: boolean;
}

export const typeLabel = (c: Category): string => CATEGORY_LABEL[c];
export const priceLabel = (p: number): string => (p ? '$'.repeat(p) : 'Free');

/** Only http(s) links are shown. */
export const safeUrl = (u: string | undefined): string | null => {
  if (!u) return null;
  try {
    return safeHttpUrl(/^https?:\/\//i.test(u) ? u : `https://${u}`) ?? null;
  } catch {
    return null;
  }
};

/** `en:Hagia Sophia` -> the article's URL. */
export function wikipediaUrl(tag: string | undefined): string | null {
  const m = tag ? /^([a-z-]{2,12}):(.+)$/i.exec(tag) : null;
  return m ? `https://${m[1]!.toLowerCase()}.wikipedia.org/wiki/${encodeURIComponent(m[2]!.trim().replace(/ /g, '_'))}` : null;
}

export const googleMapsFor = (c: LatLng): string => `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lng}`;

export function sheetFromCandidate(d: PlaceDetails & { coords: LatLng }): SheetData {
  const s: SheetData = {
    id: d.placeId,
    name: d.name,
    category: d.category,
    coords: d.coords,
    address: d.address,
    rating: d.rating,
    ratingCount: d.ratingCount,
    popularity: d.popularity ?? null,
    priceLevel: d.priceLevel,
    hours: d.hours,
    visitMinutes: d.visitMinutes,
    indoor: d.indoor,
    mustSee: false,
    saved: false,
    added: false,
    fromList: false,
    mapsUrl: googleMapsFor(d.coords),
    photo: seedOfCandidate(d),
    photoByDetails: false,
  };
  if (d.website) s.website = d.website;
  if (d.wikipedia) s.wikipedia = d.wikipedia;
  if (d.popularTimes) s.popularTimes = d.popularTimes;
  return s;
}

/** A place of the trip; `cand` (when the result list still knows it) adds what Place does not store. */
export function sheetFromSaved(p: Place & { coords: LatLng }, cand?: PlaceDetails): SheetData {
  const s: SheetData = {
    id: p.id,
    name: p.name,
    category: p.category,
    coords: p.coords,
    address: p.address ?? cand?.address ?? '',
    rating: p.rating ?? cand?.rating ?? null,
    ratingCount: p.ratingCount ?? cand?.ratingCount ?? null,
    popularity: cand?.popularity ?? null,
    priceLevel: p.priceLevel ?? cand?.priceLevel ?? null,
    hours: p.hours ?? cand?.hours ?? null,
    visitMinutes: p.visitMinutes ?? cand?.visitMinutes ?? 45,
    indoor: cand?.indoor ?? isIndoor(p.category),
    mustSee: p.mustSee,
    saved: true,
    added: p.source === 'discover',
    fromList: p.source === 'import',
    mapsUrl: p.mapsUrl,
    photo: {
      id: p.id,
      name: p.name,
      coords: p.coords,
      photos: [...(cand?.photos?.filter(isGooglePhotoName) ?? googleSession().extra(p.id)?.photos ?? []), ...(p.photos?.length ? p.photos : (cand?.photos ?? []).filter((x) => !isGooglePhotoName(x)))],
      photoCredits: p.photos?.length ? p.photoCredits : cand?.photoCredits,
      photoAttributions: cand?.photoAttributions ?? googleSession().extra(p.id)?.attributions,
      wikidata: cand?.wikidata,
      wikipedia: cand?.wikipedia,
      commons: cand?.commons,
      category: p.category,
      city: p.city,
      countryCode: p.countryCode,
    },
    photoByDetails: !cand,
  };
  if (cand?.website) s.website = cand.website;
  if (cand?.wikipedia) s.wikipedia = cand.wikipedia;
  if (cand?.popularTimes) s.popularTimes = cand.popularTimes;
  if (p.lists) s.lists = p.lists;
  if (p.note) s.note = p.note;
  return s;
}
