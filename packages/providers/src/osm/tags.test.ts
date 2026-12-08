import { describe, expect, it } from 'vitest';
import type { Category } from '@detour/shared';
import { CATEGORY_SELECTORS, isIndoor, overpassFilters, priceLevelFromTags, tagsToCategory, typicalVisitMinutes } from './tags';

const TABLE: [Record<string, string>, Category][] = [
  [{ amenity: 'restaurant' }, 'food'],
  [{ amenity: 'fast_food' }, 'food'],
  [{ amenity: 'food_court' }, 'food'],
  [{ amenity: 'pub' }, 'food'],
  [{ amenity: 'cafe' }, 'cafe'],
  [{ amenity: 'ice_cream' }, 'cafe'],
  [{ shop: 'bakery' }, 'cafe'],
  [{ shop: 'coffee' }, 'cafe'],
  [{ tourism: 'viewpoint' }, 'viewpoint'],
  [{ man_made: 'tower', tourism: 'attraction' }, 'viewpoint'],
  [{ man_made: 'tower' }, 'other'],
  [{ natural: 'beach' }, 'water'],
  [{ natural: 'bay' }, 'water'],
  [{ natural: 'spring' }, 'water'],
  [{ natural: 'waterfall' }, 'water'],
  [{ waterway: 'waterfall' }, 'water'],
  [{ leisure: 'marina' }, 'water'],
  [{ leisure: 'swimming_area' }, 'water'],
  [{ leisure: 'beach_resort' }, 'water'],
  [{ leisure: 'park' }, 'nature'],
  [{ leisure: 'garden' }, 'nature'],
  [{ leisure: 'nature_reserve' }, 'nature'],
  [{ natural: 'peak' }, 'nature'],
  [{ natural: 'wood' }, 'nature'],
  [{ natural: 'cave_entrance' }, 'nature'],
  [{ boundary: 'national_park' }, 'nature'],
  [{ tourism: 'museum' }, 'culture'],
  [{ tourism: 'gallery' }, 'culture'],
  [{ tourism: 'attraction', historic: 'monument' }, 'culture'],
  [{ historic: 'castle' }, 'culture'],
  [{ amenity: 'place_of_worship', religion: 'muslim' }, 'culture'],
  [{ amenity: 'theatre' }, 'culture'],
  [{ amenity: 'arts_centre' }, 'culture'],
  [{ amenity: 'library' }, 'culture'],
  [{ shop: 'clothes' }, 'shopping'],
  [{ shop: 'mall' }, 'shopping'],
  [{ amenity: 'marketplace' }, 'shopping'],
  [{ tourism: 'theme_park' }, 'activity'],
  [{ tourism: 'zoo' }, 'activity'],
  [{ tourism: 'aquarium' }, 'activity'],
  [{ leisure: 'water_park' }, 'activity'],
  [{ leisure: 'sports_centre' }, 'activity'],
  [{ leisure: 'golf_course' }, 'activity'],
  [{ leisure: 'ice_rink' }, 'activity'],
  [{ sport: 'climbing' }, 'activity'],
  [{ aerialway: 'gondola' }, 'activity'],
  [{ railway: 'station' }, 'transport'],
  [{ railway: 'halt' }, 'transport'],
  [{ aeroway: 'aerodrome' }, 'transport'],
  [{ aeroway: 'terminal' }, 'transport'],
  [{ amenity: 'bus_station' }, 'transport'],
  [{ amenity: 'ferry_terminal' }, 'transport'],
  [{ tourism: 'hotel' }, 'stay'],
  [{ tourism: 'hostel' }, 'stay'],
  [{ tourism: 'guest_house' }, 'stay'],
  [{ tourism: 'motel' }, 'stay'],
  [{ tourism: 'apartment' }, 'stay'],
  [{ tourism: 'resort' }, 'stay'],
  [{ tourism: 'attraction' }, 'culture'],
  [{ highway: 'bus_stop' }, 'other'],
  [{}, 'other'],
  [{ name: 'Foo' }, 'other'],
  [{ amenity: 'restaurant', tourism: 'hotel' }, 'stay'],
  [{ sport: 'no' }, 'other'],
];

describe('tagsToCategory', () => {
  it.each(TABLE)('%j -> %s', (tags, cat) => expect(tagsToCategory(tags)).toBe(cat));

  it('every Overpass selector value round-trips to its own category (single source of truth)', () => {
    for (const [cat, sels] of Object.entries(CATEGORY_SELECTORS)) {
      for (const sel of sels) {
        const tags: Record<string, string> = {};
        for (const [k, vals] of sel) tags[k] = vals === '*' ? 'x' : (vals[0] ?? '');
        // a selector may be shadowed by a higher-priority category only if that is declared (none expected)
        expect(tagsToCategory(tags), JSON.stringify(tags)).toBe(cat);
        for (const [k, vals] of sel) if (vals !== '*') for (const v of vals) expect(tagsToCategory({ ...tags, [k]: v }), `${k}=${v}`).toBe(cat);
      }
    }
  });
});

describe('overpassFilters', () => {
  it('builds filters for the requested categories only', () => {
    const f = overpassFilters(['cafe']);
    expect(f).toContain('["amenity"~"^(cafe|ice_cream)$"]');
    expect(f.join('')).not.toContain('restaurant');
    expect(overpassFilters(['other'])).toEqual([]);
    expect(overpassFilters(['viewpoint'])).toContain('["man_made"="tower"]["tourism"]');
    expect(overpassFilters(['shopping'])).toContain('["shop"]');
  });
});

describe('isIndoor / visit minutes / price', () => {
  it('indoor', () => {
    expect(isIndoor({ tourism: 'museum' })).toBe(true);
    expect(isIndoor({ amenity: 'restaurant' })).toBe(true);
    expect(isIndoor({ leisure: 'park' })).toBe(false);
    expect(isIndoor({ tourism: 'viewpoint' })).toBe(false);
    expect(isIndoor({ historic: 'ruins' })).toBe(false);
    expect(isIndoor({ amenity: 'place_of_worship' })).toBe(true);
    expect(isIndoor({ amenity: 'marketplace' })).toBe(false);
    expect(isIndoor({ leisure: 'sports_centre' })).toBe(true);
    expect(isIndoor({ leisure: 'park', indoor: 'yes' })).toBe(true);
    expect(isIndoor({ amenity: 'restaurant', outdoor: 'yes' })).toBe(false);
  });
  it('visit minutes', () => {
    expect(typicalVisitMinutes({ tourism: 'museum' }, 'culture')).toBe(90);
    expect(typicalVisitMinutes({ tourism: 'viewpoint' }, 'viewpoint')).toBe(20);
    expect(typicalVisitMinutes({ tourism: 'theme_park' }, 'activity')).toBe(240);
    expect(typicalVisitMinutes({ natural: 'beach' }, 'water')).toBe(120);
    expect(typicalVisitMinutes({ amenity: 'cafe' }, 'cafe')).toBe(40);
    expect(typicalVisitMinutes({ shop: 'shoes' }, 'shopping')).toBe(45);
    expect(typicalVisitMinutes({}, 'other')).toBe(30);
  });
  it('price is unavailable', () => expect(priceLevelFromTags({ amenity: 'restaurant', fee: 'yes' })).toBeUndefined());
});
