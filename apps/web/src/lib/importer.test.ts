/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ImportError, parseSavedPlaces } from './importer';

const FIXTURE = fileURLToPath(new URL('../../../../fixtures/Saved Places.json', import.meta.url));

interface F {
  coords?: [number, number];
  url?: string;
  date?: string;
  loc?: { name?: string; address?: string; country_code?: string } | null;
}
const feat = (o: F) => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: o.coords ?? [0, 0] },
  properties: {
    date: o.date ?? '2026-01-01T00:00:00Z',
    google_maps_url: o.url ?? 'http://maps.google.com/?cid=1',
    ...(o.loc === null ? { Comment: 'No location information is available for this saved place' } : { location: o.loc ?? { name: 'X', address: 'A', country_code: 'TR' } }),
  },
});
const fc = (...features: unknown[]) => ({ type: 'FeatureCollection', features });

describe('parseSavedPlaces (synthetic)', () => {
  it('parses a normal feature', () => {
    const r = parseSavedPlaces(
      fc(feat({ coords: [29.13, 40.1], url: 'http://maps.google.com/?cid=2176838184755906794', date: '2026-12-01T10:12:18Z', loc: { name: 'Uludag Ski Center', address: 'Bursa', country_code: 'tr' } })),
    );
    const p = r.places[0]!;
    expect(p).toMatchObject({
      id: 'cid:2176838184755906794',
      cid: '2176838184755906794',
      name: 'Uludag Ski Center',
      countryCode: 'TR',
      coords: { lat: 40.1, lng: 29.13 },
      coordsSource: 'export',
      mapsUrl: 'https://www.google.com/maps?cid=2176838184755906794',
      savedAt: '2026-12-01T10:12:18Z',
      categorySource: 'guess',
      mustSee: false,
      source: 'import',
    });
    expect(r.stats).toMatchObject({ total: 1, withCoords: 1, unresolved: 0, skipped: 0 });
  });

  it('recovers coords from ?q=lat,lng', () => {
    const r = parseSavedPlaces(fc(feat({ loc: null, url: 'http://maps.google.com/?q=64.359774,-21.545081' })));
    const p = r.places[0]!;
    expect(p.coords).toEqual({ lat: 64.359774, lng: -21.545081 });
    expect(p.coordsSource).toBe('url');
    expect(p.name).toContain('Dropped pin');
    expect(p.id).toBe('ll:64.359774,-21.545081');
    expect(p.mapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=64.359774,-21.545081');
    expect(r.stats.recoveredFromUrl).toBe(1);
    expect(r.unresolved).toHaveLength(0);
  });

  it('keeps name and ftid when only ?q=name&ftid', () => {
    const r = parseSavedPlaces(
      fc(feat({ loc: null, url: 'http://maps.google.com/?q=Ma%C5%9Fukiye,+Kartepe/Kocaeli,+T%C3%BCrkiye&ftid=0x14cb57f03e439a1b:0x51eae9ad95c87ea4' })),
    );
    const p = r.places[0]!;
    expect(p.name).toBe('Maşukiye, Kartepe/Kocaeli, Türkiye');
    expect(p.ftid).toBe('0x14cb57f03e439a1b:0x51eae9ad95c87ea4');
    expect(p.id).toBe('ftid:0x14cb57f03e439a1b:0x51eae9ad95c87ea4');
    expect(p.coords).toBeNull();
    expect(p.coordsSource).toBe('none');
    expect(r.unresolved).toEqual([p]);
    expect(r.stats.unresolved).toBe(1);
  });

  it('handles empty q with ftid', () => {
    const r = parseSavedPlaces(fc(feat({ loc: null, url: 'http://maps.google.com/?q&ftid=0x1:0x2' })));
    expect(r.places[0]!.name).toBeTruthy();
    expect(r.places[0]!.id).toBe('ftid:0x1:0x2');
  });

  it('leaves countryCode undefined when missing and counts it', () => {
    const r = parseSavedPlaces(fc(feat({ coords: [1, 2], loc: { name: 'N', address: 'A' } })));
    expect(r.places[0]!.countryCode).toBeUndefined();
    expect(r.stats.missingCountry).toBe(1);
  });

  it('treats [0,0] as no coordinates even with location', () => {
    const r = parseSavedPlaces(fc(feat({ coords: [0, 0], url: 'http://maps.google.com/?cid=5', loc: { name: 'Z' } })));
    expect(r.places[0]!.coords).toBeNull();
    expect(r.unresolved).toHaveLength(1);
  });

  it('keeps cid as exact string beyond MAX_SAFE_INTEGER', () => {
    const cid = '18446744073709551615';
    const r = parseSavedPlaces(fc(feat({ coords: [1, 2], url: `http://maps.google.com/?cid=${cid}` })));
    expect(r.places[0]!.cid).toBe(cid);
    expect(r.places[0]!.mapsUrl).toBe(`https://www.google.com/maps?cid=${cid}`);
  });

  it('preserves non-Latin text', () => {
    const r = parseSavedPlaces(fc(feat({ coords: [3, 4], loc: { name: 'مطعم الأمير', address: 'شارع الحبيب بورقيبة، تونس', country_code: 'TN' } })));
    expect(r.places[0]!.name).toBe('مطعم الأمير');
    expect(r.places[0]!.address).toBe('شارع الحبيب بورقيبة، تونس');
    expect(r.places[0]!.category).toBe('food');
  });

  describe('dedupe', () => {
    it('same cid keeps earliest saved', () => {
      const r = parseSavedPlaces(
        fc(
          feat({ coords: [1, 2], url: 'http://maps.google.com/?cid=9', date: '2026-05-01T00:00:00Z', loc: { name: 'Later' } }),
          feat({ coords: [1, 2], url: 'http://maps.google.com/?cid=9', date: '2026-01-01T00:00:00Z', loc: { name: 'Earlier' } }),
        ),
      );
      expect(r.places).toHaveLength(1);
      expect(r.places[0]!.name).toBe('Earlier');
      expect(r.stats.duplicatesRemoved).toBe(1);
      expect(r.stats.total).toBe(2);
    });
    it('same ftid', () => {
      const u = 'http://maps.google.com/?q=A&ftid=0xa:0xb';
      const r = parseSavedPlaces(fc(feat({ loc: null, url: u }), feat({ loc: null, url: u, date: '2025-01-01T00:00:00Z' })));
      expect(r.places).toHaveLength(1);
      expect(r.places[0]!.savedAt).toBe('2025-01-01T00:00:00Z');
    });
    it('same normalised name + coords rounded to 5 decimals', () => {
      const r = parseSavedPlaces(
        fc(
          feat({ coords: [10.123456, 20.654321], url: 'http://maps.google.com/?cid=1', loc: { name: 'Blue  Mosque' } }),
          feat({ coords: [10.1234561, 20.6543214], url: 'http://maps.google.com/?q=x&ftid=0x1:0x2', loc: { name: 'blue mosque' } }),
        ),
      );
      expect(r.places).toHaveLength(1);
      expect(r.stats.duplicatesRemoved).toBe(1);
    });
    it('same name + coords but different cids are distinct places', () => {
      const r = parseSavedPlaces(
        fc(
          feat({ coords: [10, 20], url: 'http://maps.google.com/?cid=1', loc: { name: 'A' } }),
          feat({ coords: [10, 20], url: 'http://maps.google.com/?cid=2', loc: { name: 'A' } }),
        ),
      );
      expect(r.places).toHaveLength(2);
    });
    it('different names at the same coords are kept', () => {
      const r = parseSavedPlaces(
        fc(
          feat({ coords: [10, 20], url: 'http://maps.google.com/?cid=1', loc: { name: 'A' } }),
          feat({ coords: [10, 20], url: 'http://maps.google.com/?cid=2', loc: { name: 'B' } }),
        ),
      );
      expect(r.places).toHaveLength(2);
    });
  });

  describe('errors and malformed input', () => {
    it.each([null, 'x', 5, [], undefined])('rejects non-object %j', (v) => {
      expect(() => parseSavedPlaces(v)).toThrow(ImportError);
    });
    it('rejects wrong type', () => {
      expect(() => parseSavedPlaces({ type: 'Feature', features: [] })).toThrow(ImportError);
    });
    it('rejects non-array features', () => {
      expect(() => parseSavedPlaces({ type: 'FeatureCollection', features: {} })).toThrow(ImportError);
    });
    it('rejects empty collection', () => {
      expect(() => parseSavedPlaces(fc())).toThrow(/no saved places/);
    });
    it('skips malformed features and counts them', () => {
      const r = parseSavedPlaces(fc(null, 5, {}, { properties: {} }, { properties: { google_maps_url: 'http://maps.google.com/' } }, feat({ coords: [1, 2] })));
      expect(r.places).toHaveLength(1);
      expect(r.stats.skipped).toBe(5);
      expect(r.stats.total).toBe(6);
    });
    it('throws when every feature is malformed', () => {
      expect(() => parseSavedPlaces(fc(null, {}))).toThrow(ImportError);
    });
  });
});

describe('parseSavedPlaces (fixture)', () => {
  const exists = existsSync(FIXTURE);
  const load = () => JSON.parse(readFileSync(FIXTURE, 'utf8'));

  it.skipIf(!exists)('matches expected counts', () => {
    const r = parseSavedPlaces(load());
    expect(r.stats.total).toBe(171);
    expect(r.stats.skipped).toBe(0);
    expect(r.stats.duplicatesRemoved).toBe(0);
    expect(r.places).toHaveLength(171);
    expect(r.stats.recoveredFromUrl).toBe(5);
    expect(r.stats.unresolved).toBe(18);
    expect(r.unresolved).toHaveLength(18);
    expect(r.stats.withCoords).toBe(153);
    expect(r.places.filter((p) => p.cid)).toHaveLength(148);
    expect(r.stats.missingCountry).toBe(21);
  });

  it.skipIf(!exists)('has unique ids and normalised URLs', () => {
    const r = parseSavedPlaces(load());
    expect(new Set(r.places.map((p) => p.id)).size).toBe(r.places.length);
    for (const p of r.places) expect(p.mapsUrl.startsWith('http://maps.google.com')).toBe(false);
  });

  it.skipIf(!exists)('cids match the source URLs textually', () => {
    const json = load();
    const r = parseSavedPlaces(json);
    const src = new Set<string>();
    for (const f of json.features) {
      const m = /[?&]cid=(\d+)/.exec(f.properties.google_maps_url);
      if (m?.[1]) src.add(m[1]);
    }
    for (const p of r.places) {
      if (!p.cid) continue;
      expect(p.cid).toMatch(/^\d+$/);
      expect(src.has(p.cid)).toBe(true);
    }
  });

  it.skipIf(!exists)('preserves non-ASCII names', () => {
    const json = load();
    const r = parseSavedPlaces(json);
    const names = new Set(r.places.map((p) => p.name));
    const srcNonAscii: string[] = json.features
      .map((f: { properties: { location?: { name?: string } } }) => f.properties.location?.name)
      .filter((n: string | undefined): n is string => !!n && /[^\x00-\x7f]/.test(n));
    expect(srcNonAscii.length).toBeGreaterThan(0);
    for (const n of srcNonAscii) expect(names.has(n)).toBe(true);
  });
});
