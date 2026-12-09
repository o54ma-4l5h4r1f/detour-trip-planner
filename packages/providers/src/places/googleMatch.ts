/** Picks the saved place among Text Search candidates (name similarity + distance). */
import { haversineM, type LatLng } from '@detour/shared';
import { MATCH_MIN_NAME, MATCH_MIN_SCORE, nameSimilarity, nameVariants } from '../osm/match';
import type { PlaceDetails } from './types';

/** Candidates farther than this from the saved coordinates are ignored (the bias circle is 300 m; it is only a bias). */
export const GOOGLE_MATCH_MAX_M = 500;
/** Name-only lookups have no distance evidence, so the name alone must be convincing. */
export const GOOGLE_NAME_ONLY_MIN = 0.7;

export interface GoogleMatchWanted {
  name: string;
  at?: LatLng;
  /** Decimal Google customer id from Takeout; matches `googleMapsUri` = `https://maps.google.com/?cid=<cid>`. */
  cid?: string;
}

/**
 * score = 0.75 * name similarity + 0.25 * proximity (like the OSM matcher). A cid hit is certain. Returns null when
 * nothing is convincing: a wrong rating is worse than none.
 */
export function pickGoogleMatch(
  want: GoogleMatchWanted,
  cands: readonly PlaceDetails[],
): { place: PlaceDetails; confidence: number } | null {
  const variants = nameVariants(want.name);
  let best: { place: PlaceDetails; score: number; nameScore: number } | null = null;
  for (const c of cands) {
    if (want.cid && /^\d+$/.test(want.cid) && c.mapsUrl.includes(`cid=${want.cid}`)) {
      return { place: c, confidence: 0.98 };
    }
    const nameScore = Math.max(...variants.map((v) => nameSimilarity(v, c.name)));
    let score = nameScore;
    if (want.at) {
      if (!c.coords) continue;
      const d = haversineM(want.at, c.coords);
      if (d > GOOGLE_MATCH_MAX_M) continue;
      score = 0.75 * nameScore + 0.25 * Math.max(0, 1 - d / GOOGLE_MATCH_MAX_M);
    }
    if (!best || score > best.score) best = { place: c, score, nameScore };
  }
  if (!best) return null;
  const minScore = want.at ? MATCH_MIN_SCORE : GOOGLE_NAME_ONLY_MIN;
  if (best.nameScore < MATCH_MIN_NAME || best.score < minScore) return null;
  return { place: best.place, confidence: Math.round(Math.min(1, best.score) * 100) / 100 };
}
