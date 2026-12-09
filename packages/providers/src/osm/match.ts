/** Name normalisation + similarity used to match a saved place to an OSM object. */
import { haversineM, type LatLng } from '@detour/shared';
import { tagsToCategory, type Tags } from './tags';

const EXTRA_FOLD: Record<string, string> = { 'ı': 'i', 'ß': 'ss', 'ł': 'l', 'đ': 'd', 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ð': 'd', 'þ': 'th',
  // Arabic: alef variants, alef maqsura, ta marbuta, tatweel (kashida) are spelling variants of the same word
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا', 'ى': 'ي', 'ة': 'ه', 'ـ': '' };

/** Words that carry no identity ("Hotel X" == "X"). */
const STOP = new Set([
  'the', 'a', 'an', 'and', 'of', 'at', 'in', 'hotel', 'restaurant', 'cafe', 'bar', 'pub', 'hostel', 'bistro',
  'ristorante', 'restaurante', 'restoran', 'lokanta', 'lokantasi', 'ltd', 'inc', 'co', 'llc', 'shop', 'store',
]);
/** Category-like words: matching ONLY on these is not evidence ("Mosque" vs "Blue Mosque"). */
const GENERIC = new Set([
  'mosque', 'church', 'cathedral', 'museum', 'park', 'market', 'beach', 'castle', 'tower', 'square', 'temple',
  'palace', 'garden', 'gardens', 'bridge', 'station', 'old', 'new', 'city', 'town', 'central', 'national',
  'cami', 'camii', 'musee', 'museo', 'plaza', 'place', 'saint', 'san', 'santa', 'st', 'de', 'la', 'le', 'el',
  'il', 'der', 'die', 'das', 'del', 'di', 'da', 'do',
]);

export function foldText(s: string): string {
  let out = s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
  out = out.replace(/[ıßłđøæœðþأإآٱىةـ]/g, (c) => EXTRA_FOLD[c] ?? c);
  return out
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function nameTokens(s: string): string[] {
  const all = foldText(s).split(' ').filter(Boolean);
  const kept = all.filter((t) => !STOP.has(t));
  return kept.length > 0 ? kept : all;
}

/** Identity-carrying tokens: no stop words, no category-like words ("Hagia Sophia Grand Mosque" -> hagia, sophia, grand). */
export function significantTokens(s: string): string[] {
  return nameTokens(s).filter((t) => !GENERIC.has(t));
}

/** Character bigrams per token (never across token boundaries); one-char tokens count as themselves. */
const bigramsOf = (tokens: readonly string[]): Map<string, number> => {
  const m = new Map<string, number>();
  for (const t of tokens) {
    const grams = t.length < 2 ? [t] : Array.from({ length: t.length - 1 }, (_, i) => t.slice(i, i + 2));
    for (const g of grams) m.set(g, (m.get(g) ?? 0) + 1);
  }
  return m;
};

function bigramDice(a: readonly string[], b: readonly string[]): number {
  const A = bigramsOf(a);
  const B = bigramsOf(b);
  let na = 0;
  let nb = 0;
  let inter = 0;
  for (const n of A.values()) na += n;
  for (const n of B.values()) nb += n;
  for (const [g, n] of A) inter += Math.min(n, B.get(g) ?? 0);
  return na + nb === 0 ? 0 : (2 * inter) / (na + nb);
}

function lev1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
}

const tokenEq = (a: string, b: string): boolean =>
  a === b || (a.length >= 5 && b.length >= 5 && lev1(a, b)) || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** 0..1 similarity of two display names (case/diacritics/punctuation/stop-word insensitive, any script). */
export function nameSimilarity(a: string, b: string): number {
  const fa = foldText(a);
  const fb = foldText(b);
  if (!fa || !fb) return 0;
  if (fa === fb) return 1;
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.join(' ') === tb.join(' ')) return 0.97;
  const usedB = new Set<number>();
  let inter = 0;
  let strong = 0;
  for (const x of ta) {
    const j = tb.findIndex((y, idx) => !usedB.has(idx) && tokenEq(x, y));
    if (j >= 0) {
      usedB.add(j);
      inter++;
      if (!GENERIC.has(x)) strong++;
    }
  }
  const dice = ta.length + tb.length > 0 ? (2 * inter) / (ta.length + tb.length) : 0;
  const containment = inter / Math.min(ta.length, tb.length);
  const tokenScore = strong > 0 ? Math.max(dice, 0.85 * containment) : dice * 0.8;
  const gram = bigramDice(ta, tb) * 0.85;
  return Math.min(1, Math.max(tokenScore, gram));
}

const NAME_KEY_RE = /^(?:name(?::[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]+)*)?|alt_name(?::[A-Za-z]{2,3})?|official_name(?::[A-Za-z]{2,3})?|short_name|int_name|loc_name|old_name|brand|brand:[a-z]{2,3})$/;

/** Every plausible name of an OSM element. */
export function candidateNames(tags: Tags): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(tags)) {
    if (!NAME_KEY_RE.test(k) || !v) continue;
    for (const part of v.split(';')) {
      const t = part.trim();
      if (t) out.add(t);
    }
  }
  return [...out];
}

/** Best similarity between any variant of the wanted name and any name of the element. */
export function bestNameScore(wanted: string | string[], tags: Tags): number {
  const wants = Array.isArray(wanted) ? wanted : [wanted];
  let best = 0;
  for (const w of wants) for (const n of candidateNames(tags)) best = Math.max(best, nameSimilarity(w, n));
  return best;
}

/** "Hagia Sophia, Istanbul, Türkiye" -> ["Hagia Sophia, Istanbul, Türkiye", "Hagia Sophia"]. */
export function nameVariants(name: string): string[] {
  const full = name.trim();
  const first = full.split(',')[0]?.trim() ?? '';
  const out = [full];
  if (first && first !== full) out.push(first);
  return out;
}

export interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Tags;
}

export const elementCoords = (e: OsmElement): LatLng | null => {
  if (typeof e.lat === 'number' && typeof e.lon === 'number') return { lat: e.lat, lng: e.lon };
  if (e.center) return { lat: e.center.lat, lng: e.center.lon };
  return null;
};

export const MATCH_MIN_NAME = 0.55;
export const MATCH_MIN_SCORE = 0.6;

export interface Scored {
  element: OsmElement;
  coords: LatLng;
  nameScore: number;
  distanceM: number;
  score: number;
}

/**
 * Score = 0.75 * name similarity + 0.25 * proximity (linear to 0 at `maxM`).
 * Returns the best candidate within maxM, or null. `confident` is false below the thresholds.
 */
export function pickBest(
  wantedName: string,
  at: LatLng,
  elements: readonly OsmElement[],
  maxM: number,
): { best: Scored; confident: boolean } | null {
  const variants = nameVariants(wantedName);
  let best: Scored | null = null;
  for (const e of elements) {
    if (!e.tags) continue;
    const c = elementCoords(e);
    if (!c) continue;
    const d = haversineM(at, c);
    if (d > maxM) continue;
    const nameScore = bestNameScore(variants, e.tags);
    // tiny tie-breaker: richer objects (the building way carrying hours) beat bare duplicates
    const richness = Math.min(Object.keys(e.tags).length, 30) / 30 * 0.01 + (e.tags.opening_hours ? 0.01 : 0);
    // a real POI beats same-named plumbing (the pedestrian way around the Colosseum, a bus stop, a boundary)
    const isPoi = tagsToCategory(e.tags) !== 'other';
    const kind = isPoi ? 0.05 : e.tags.highway || e.tags.railway || e.tags.route || e.tags.boundary || e.tags.landuse ? -0.1 : 0;
    const score = Math.min(1, 0.75 * nameScore + 0.25 * Math.max(0, 1 - d / maxM) + richness + kind);
    if (!best || score > best.score) best = { element: e, coords: c, nameScore, distanceM: d, score };
  }
  if (!best) return null;
  return { best, confident: best.nameScore >= MATCH_MIN_NAME && best.score >= MATCH_MIN_SCORE };
}
