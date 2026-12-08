/**
 * OSM tags -> Detour categories. One selector table drives BOTH `tagsToCategory` (classifying an
 * element) and the Overpass filters used by nearby(), so they cannot drift apart
 * (tags.test.ts asserts every selector round-trips).
 */
import type { Category } from '@detour/shared';

export type Tags = Record<string, string>;
/** One clause: key matches any of `values`, or just exists when '*'. */
export type Clause = readonly [key: string, values: readonly string[] | '*'];
/** A conjunction of clauses. */
export type Selector = readonly Clause[];

const STAY = ['hotel', 'hostel', 'guest_house', 'motel', 'apartment', 'resort', 'camp_site', 'chalet', 'caravan_site'];

/** Priority order matters: first category with a matching selector wins. */
export const CATEGORY_ORDER: readonly Category[] = [
  'stay',
  'transport',
  'viewpoint',
  'cafe',
  'food',
  'water',
  'nature',
  'culture',
  'activity',
  'shopping',
];

export const CATEGORY_SELECTORS: Record<Exclude<Category, 'other'>, readonly Selector[]> = {
  stay: [[['tourism', STAY]]],
  transport: [
    [['railway', ['station', 'halt']]],
    [['aeroway', ['aerodrome', 'terminal']]],
    [['amenity', ['bus_station', 'ferry_terminal']]],
  ],
  viewpoint: [
    [['tourism', ['viewpoint']]],
    [
      ['man_made', ['tower']],
      ['tourism', '*'],
    ],
  ],
  cafe: [
    [['amenity', ['cafe', 'ice_cream']]],
    [['shop', ['bakery', 'pastry', 'coffee', 'tea', 'confectionery']]],
  ],
  food: [[['amenity', ['restaurant', 'fast_food', 'food_court', 'pub', 'bar', 'biergarten']]]],
  water: [
    [['natural', ['beach', 'bay', 'spring', 'hot_spring', 'waterfall']]],
    [['waterway', ['waterfall']]],
    [['leisure', ['marina', 'swimming_area', 'beach_resort']]],
  ],
  nature: [
    [['leisure', ['park', 'garden', 'nature_reserve']]],
    [['natural', ['peak', 'wood', 'cave_entrance', 'volcano']]],
    [['boundary', ['national_park']]],
  ],
  culture: [
    [['tourism', ['museum', 'gallery', 'artwork']]],
    [
      ['tourism', ['attraction']],
      ['historic', '*'],
    ],
    [['historic', '*']],
    [['amenity', ['place_of_worship', 'theatre', 'arts_centre', 'library', 'cinema']]],
    [['tourism', ['attraction']]],
  ],
  activity: [
    [['tourism', ['theme_park', 'zoo', 'aquarium']]],
    [['leisure', ['water_park', 'sports_centre', 'golf_course', 'ice_rink']]],
    [['sport', '*']],
    [['aerialway', '*']],
  ],
  shopping: [[['shop', '*']], [['amenity', ['marketplace']]]],
};

const clauseMatches = (t: Tags, [key, values]: Clause): boolean => {
  const v = t[key];
  if (v === undefined || v === '' || v === 'no') return false;
  return values === '*' || values.includes(v);
};
const selectorMatches = (t: Tags, s: Selector): boolean => s.every((c) => clauseMatches(t, c));

/** The selector that decided the category (for providerTypes), or null. */
function decisive(t: Tags): { category: Category; selector: Selector } | null {
  for (const cat of CATEGORY_ORDER) {
    const sels = CATEGORY_SELECTORS[cat as Exclude<Category, 'other'>];
    for (const s of sels) if (selectorMatches(t, s)) return { category: cat, selector: s };
  }
  return null;
}

export function tagsToCategory(tags: Tags): Category {
  return decisive(tags)?.category ?? 'other';
}

/** `key=value` tags that decided the category, e.g. ["tourism=museum"]. */
export function decisiveTags(tags: Tags): string[] {
  const d = decisive(tags);
  if (!d) return [];
  return d.selector.map(([k]) => `${k}=${tags[k] ?? ''}`);
}

const INDOOR_CATS: ReadonlySet<Category> = new Set(['food', 'cafe', 'culture', 'shopping', 'stay']);
const OUTDOOR_CULTURE = new Set([
  'monument', 'memorial', 'ruins', 'archaeological_site', 'castle', 'fort', 'city_gate', 'wayside_cross',
  'wayside_shrine', 'tomb', 'battlefield', 'bridge', 'citywalls', 'aqueduct', 'lighthouse', 'ship', 'artwork',
]);
const INDOOR_ACTIVITY = new Set(['sports_centre', 'ice_rink', 'aquarium']);

/** Is the visit mainly under a roof (matters for rain-day planning)? */
export function isIndoor(tags: Tags): boolean {
  if (tags.indoor === 'yes') return true;
  if (tags.indoor === 'no' || tags.outdoor === 'yes') return false;
  const cat = tagsToCategory(tags);
  if (cat === 'culture') {
    if (tags.tourism === 'museum' || tags.tourism === 'gallery' || tags.amenity) return true;
    if (tags.historic && OUTDOOR_CULTURE.has(tags.historic)) return false;
    if (tags.tourism === 'artwork' || tags.tourism === 'attraction') return false;
    return true;
  }
  if (cat === 'shopping') return tags.amenity !== 'marketplace';
  if (cat === 'activity') return INDOOR_ACTIVITY.has(tags.leisure ?? '') || tags.tourism === 'aquarium';
  return INDOOR_CATS.has(cat);
}

const VISIT_BY_TAG: [key: string, value: string, minutes: number][] = [
  ['tourism', 'museum', 90],
  ['tourism', 'gallery', 60],
  ['tourism', 'viewpoint', 20],
  ['tourism', 'theme_park', 240],
  ['tourism', 'zoo', 180],
  ['tourism', 'aquarium', 120],
  ['tourism', 'artwork', 10],
  ['tourism', 'attraction', 60],
  ['natural', 'beach', 120],
  ['natural', 'peak', 150],
  ['natural', 'waterfall', 45],
  ['natural', 'bay', 60],
  ['natural', 'spring', 30],
  ['natural', 'cave_entrance', 60],
  ['natural', 'volcano', 180],
  ['leisure', 'park', 60],
  ['leisure', 'garden', 60],
  ['leisure', 'nature_reserve', 150],
  ['leisure', 'water_park', 240],
  ['leisure', 'golf_course', 240],
  ['leisure', 'ice_rink', 90],
  ['leisure', 'sports_centre', 90],
  ['leisure', 'marina', 30],
  ['leisure', 'swimming_area', 90],
  ['leisure', 'beach_resort', 150],
  ['boundary', 'national_park', 180],
  ['amenity', 'cafe', 40],
  ['amenity', 'ice_cream', 20],
  ['amenity', 'fast_food', 30],
  ['amenity', 'restaurant', 75],
  ['amenity', 'pub', 75],
  ['amenity', 'bar', 75],
  ['amenity', 'biergarten', 75],
  ['amenity', 'food_court', 45],
  ['amenity', 'place_of_worship', 30],
  ['amenity', 'theatre', 150],
  ['amenity', 'cinema', 130],
  ['amenity', 'arts_centre', 60],
  ['amenity', 'library', 30],
  ['amenity', 'marketplace', 60],
  ['shop', 'bakery', 15],
  ['shop', 'pastry', 15],
  ['shop', 'coffee', 25],
  ['shop', 'mall', 90],
  ['shop', 'department_store', 75],
  ['shop', 'supermarket', 30],
  ['historic', 'castle', 90],
  ['historic', 'fort', 75],
  ['historic', 'palace', 90],
  ['historic', 'ruins', 45],
  ['historic', 'archaeological_site', 90],
  ['historic', 'monument', 20],
  ['historic', 'memorial', 15],
  ['railway', 'station', 15],
  ['aeroway', 'aerodrome', 15],
];

/** Typical dwell time in minutes: tag-specific defaults, falling back to the category default. */
export function typicalVisitMinutes(tags: Tags, category: Category): number {
  for (const [k, v, m] of VISIT_BY_TAG) if (tags[k] === v) return m;
  if (tags.aerialway) return 45;
  if (tags.historic) return 30;
  if (tags.sport) return 90;
  const byCat: Record<Category, number> = {
    food: 60, cafe: 40, viewpoint: 20, nature: 90, water: 75, culture: 60,
    shopping: 45, activity: 120, transport: 15, stay: 0, other: 30,
  };
  return byCat[category];
}

/** OSM rarely records price; only `fee`/`charge` exist and carry no tier. Always undefined. */
export function priceLevelFromTags(_tags: Tags): number | undefined {
  return undefined;
}

const q = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Overpass tag filters (one string per selector, e.g. `["tourism"~"^(museum|gallery)$"]`) for categories. */
export function overpassFilters(categories: readonly Category[]): string[] {
  const out: string[] = [];
  for (const cat of categories) {
    if (cat === 'other') continue;
    for (const sel of CATEGORY_SELECTORS[cat]) {
      out.push(
        sel
          .map(([key, vals]) =>
            vals === '*' ? `[${q(key)}]` : vals.length === 1 ? `[${q(key)}=${q(vals[0] ?? '')}]` : `[${q(key)}~${q(`^(${vals.join('|')})$`)}]`,
          )
          .join(''),
      );
    }
  }
  return out;
}

/** Elements that match a broad selector but are noise for a trip planner. */
const NOISE_HISTORIC = new Set(['boundary_stone', 'milestone', 'wayside_cross', 'wayside_shrine', 'charcoal_pile', 'cannon', 'plaque']);
export function isNoise(tags: Tags): boolean {
  if (tags.historic && NOISE_HISTORIC.has(tags.historic) && !tags.wikidata) return true;
  if (tags.disused || tags['disused:amenity'] || tags.abandoned === 'yes') return true;
  return false;
}
