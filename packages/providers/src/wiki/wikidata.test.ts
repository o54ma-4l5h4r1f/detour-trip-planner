import { describe, expect, it } from 'vitest';
import { MemoryCache } from '../core';
import { pickClass, pickFromDescription, tagsFromClassLabel } from './classes';
import { popularityFromSitelinks } from './popularity';
import { buildSparql, parseSparql, tiersFor, wikidataNearby, type SparqlJson } from './wikidataNearby';

type Row = { item: string; label: string; loc: string; links: number; cls: string; clsLabel?: string; img?: string; site?: string; commons?: string };
const sparql = (rows: Row[]): SparqlJson => ({
  results: {
    bindings: rows.map((r) => ({
      item: { value: `http://www.wikidata.org/entity/${r.item}` },
      itemLabel: { value: r.label },
      loc: { value: r.loc },
      links: { value: String(r.links) },
      cls: { value: `http://www.wikidata.org/entity/${r.cls}` },
      ...(r.clsLabel ? { clsLabel: { value: r.clsLabel } } : {}),
      ...(r.img ? { img: { value: r.img } } : {}),
      ...(r.site ? { site: { value: r.site } } : {}),
      ...(r.commons ? { commons: { value: r.commons } } : {}),
    })),
  },
});

const ROWS: Row[] = [
  { item: 'Q1', label: 'Grand Test Mosque', loc: 'Point(28.98 41.01)', links: 60, cls: 'Q32815', clsLabel: 'mosque', img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Grand%20Test%20Mosque.jpg', site: 'https://mosque.example.test/', commons: 'Grand Test Mosque' },
  { item: 'Q1', label: 'Grand Test Mosque', loc: 'Point(28.98 41.01)', links: 60, cls: 'Q16970', clsLabel: 'church building', img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Grand%20Test%20Mosque%20side.jpg' },
  { item: 'Q2', label: 'Test Empire', loc: 'Point(28.9 41.0)', links: 200, cls: 'Q48349', clsLabel: 'empire' },
  { item: 'Q3', label: 'Test Song Contest 2004', loc: 'Point(28.9 41.0)', links: 30, cls: 'Q1656682', clsLabel: 'event' },
  { item: 'Q4', label: 'Q4', loc: 'Point(28.97 41.02)', links: 12, cls: 'Q33506', clsLabel: 'museum' },
  { item: 'Q5', label: 'Teststadt', loc: 'Point(28.97 41.02)', links: 300, cls: 'Q515', clsLabel: 'city' },
  { item: 'Q6', label: 'Glass Tower One', loc: 'Point(28.99 41.03)', links: 5, cls: 'Q11303', clsLabel: 'skyscraper' },
  { item: 'Q7', label: 'Old Bath of Test', loc: 'Point(28.99 41.03)', links: 6, cls: 'Q999999', clsLabel: 'public bathhouse museum' },
  { item: 'Q8', label: 'Unknown Thing', loc: 'Point(28.99 41.03)', links: 6, cls: 'Q888888', clsLabel: 'organization' },
  { item: 'Q9', label: 'Test Garden', loc: 'bad', links: 9, cls: 'Q22698' },
];

describe('SPARQL', () => {
  it('query: around the point, sitelink band, label languages with fallbacks', () => {
    const q = buildSparql({ lat: 41.0082, lng: 28.9784, radiusKm: 5, minLinks: 3, maxLinks: 10, limit: 100 });
    expect(q).toContain('"Point(28.97840 41.00820)"^^geo:wktLiteral');
    expect(q).toContain('wikibase:radius "5.00"');
    expect(q).toContain('FILTER(?links >= 3 && ?links < 10)');
    expect(q).toMatch(/wikibase:language "en,mul,\[AUTO_LANGUAGE\],/);
    expect(q).toContain('LIMIT 100');
    expect(buildSparql({ lat: 0, lng: 0, radiusKm: 99, minLinks: 1, limit: 1 })).toContain('wikibase:radius "15.00"');
    expect(buildSparql({ lat: 0, lng: 0, radiusKm: 5, minLinks: 1, limit: 1, lang: 'tr' })).toContain('wikibase:language "tr,mul,');
  });

  it('tiers: famous first, narrower long tail for big radii', () => {
    expect(tiersFor(5).map((t) => [t.minLinks, t.maxLinks])).toEqual([[10, undefined], [5, 10]]);
    expect(tiersFor(12)[1]?.minLinks).toBe(6);
  });

  it('parses rows into places and drops junk by class', () => {
    const { items, rejected } = parseSparql(sparql(ROWS));
    const byName = Object.fromEntries(items.map((p) => [p.name, p]));
    // junk: empire, event, city, unnamed (label = QID), unknown organisation, bad coordinates
    expect(Object.keys(byName).sort()).toEqual(['Grand Test Mosque', 'Old Bath of Test'].sort());
    expect(rejected.sort()).toEqual(['Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q8']);
    const m = byName['Grand Test Mosque']!;
    expect(m).toMatchObject({ placeId: 'wd:Q1', wikidata: 'Q1', source: 'wikidata', category: 'culture', website: 'https://mosque.example.test/', commons: 'Category:Grand Test Mosque', resolved: true });
    expect(m.coords).toEqual({ lat: 41.01, lng: 28.98 });
    expect(m.photos).toEqual([
      'https://commons.wikimedia.org/wiki/Special:FilePath/Grand_Test_Mosque.jpg?width=800',
      'https://commons.wikimedia.org/wiki/Special:FilePath/Grand_Test_Mosque_side.jpg?width=800',
    ]);
    expect(m.photoCredits?.[0]).toBe('https://commons.wikimedia.org/wiki/File:Grand_Test_Mosque.jpg');
    expect(m.popularity).toBe(popularityFromSitelinks(60, true));
    expect(m.indoor).toBe(true);
    expect(m.visitMinutes).toBe(30);
    // not in the table, but the class label says museum
    expect(byName['Old Bath of Test']?.category).toBe('culture');
  });

  it('generic classes need enough sitelinks (skyscraper >= 15)', () => {
    const rows = (links: number): Row[] => [{ item: 'Q6', label: 'Glass Tower One', loc: 'Point(1 1)', links, cls: 'Q11303' }];
    expect(parseSparql(sparql(rows(5))).items).toHaveLength(0);
    expect(parseSparql(sparql(rows(40))).items[0]?.category).toBe('culture');
  });

  it('classes: first table entry wins; label fallback only for unknown classes; excluded labels stay out', () => {
    expect(pickClass([['Q22698', 'park'], ['Q33506', 'museum']], 10)?.category).toBe('culture'); // museum is earlier in the table
    expect(pickClass([['Q55488']], 3)?.category).toBe('transport');
    expect(pickClass([['Q11707']], 3)?.category).toBe('food');
    expect(pickClass([['Q30022']], 3)?.category).toBe('cafe');
    expect(pickClass([['Q40080']], 3)?.category).toBe('water');
    expect(pickClass([['Q6017969']], 3)?.category).toBe('viewpoint');
    expect(pickClass([['Q12518']], 3)?.category).toBe('viewpoint'); // tower
    expect(pickClass([['Q43501']], 3)?.category).toBe('activity');
    expect(pickClass([['Q11315']], 3)?.category).toBe('shopping');
    expect(pickClass([['Q27686']], 3)).toBeNull(); // hotel needs 8
    expect(pickClass([['Q27686']], 9)?.category).toBe('stay');
    expect(pickClass([['Q999', 'seaside park']], 3)?.category).toBe('nature');
    expect(pickClass([['Q999', 'former church building']], 3)).toBeNull();
    expect(pickClass([['Q999', 'metro station']], 3)).toBeNull();
    expect(pickClass([['Q999', 'war museum']], 3)?.category).toBe('culture');
    expect(tagsFromClassLabel('human')).toBeNull();
    expect(pickClass([['Q33506', undefined]], 1)?.providerTypes).toEqual(['tourism=museum']);
  });

  it('descriptions: provisional class, events and states dropped', () => {
    expect(pickFromDescription('Mosque in Istanbul, Turkey')?.category).toBe('culture');
    expect(pickFromDescription('Public park in a test city')?.category).toBe('nature');
    expect(pickFromDescription('Restaurant in Test City')?.category).toBe('food');
    expect(pickFromDescription('Music event held in 2004')).toBeNull();
    expect(pickFromDescription('Former capital of the Test Empire')).toBeNull();
    expect(pickFromDescription('Mosque of the old empire')).toBeNull();
    expect(pickFromDescription('American singer')).toBeNull();
    expect(pickFromDescription('Neighbourhood in Test City')).toBeNull();
    expect(pickFromDescription(undefined)).toBeNull();
  });
});

describe('popularity from sitelinks', () => {
  it('is a documented log scale: 3 -> 15, 20 -> 50, 100 -> 90, image +5, clamped', () => {
    expect(popularityFromSitelinks(3)).toBe(15);
    expect(popularityFromSitelinks(20)).toBe(50);
    expect(popularityFromSitelinks(100)).toBe(90);
    expect(popularityFromSitelinks(3, true)).toBe(20);
    expect(popularityFromSitelinks(5000)).toBe(100);
    expect(popularityFromSitelinks(1)).toBeLessThan(5);
    expect(popularityFromSitelinks(0)).toBe(popularityFromSitelinks(1));
    let prev = -1;
    for (const l of [1, 2, 3, 5, 10, 20, 50, 100, 300]) {
      const p = popularityFromSitelinks(l);
      expect(p).toBeGreaterThanOrEqual(prev);
      prev = p;
    }
  });
});

describe('wikidataNearby', () => {
  const ok = (rows: Row[]) => new Response(JSON.stringify(sparql(rows)), { status: 200 });
  it('runs both tiers, merges, caches; a failed long tail is partial, all failed rejects', async () => {
    const urls: string[] = [];
    const cache = new MemoryCache();
    let failTail = false;
    const f = (async (url: string) => {
      urls.push(url);
      const tier = decodeURIComponent(url).includes('?links >= 10');
      if (!tier && failTail) return new Response('busy', { status: 504 });
      return ok(tier ? [ROWS[0]!] : [{ item: 'Q10', label: 'Tail Museum', loc: 'Point(28.95 41.0)', links: 4, cls: 'Q33506' }]);
    }) as unknown as typeof fetch;
    const seen: number[] = [];
    const r = await wikidataNearby({ fetch: f, cache }, { lat: 41, lng: 29, radiusM: 5000, onTier: (_r, i) => seen.push(i) });
    expect(r.items.map((p) => p.name).sort()).toEqual(['Grand Test Mosque', 'Tail Museum']);
    expect(r.failed).toBe(0);
    expect(urls).toHaveLength(2);
    await wikidataNearby({ fetch: f, cache }, { lat: 41, lng: 29, radiusM: 5000 });
    expect(urls).toHaveLength(2); // cached

    const c2 = new MemoryCache();
    failTail = true;
    const partial = await wikidataNearby({ fetch: f, cache: c2 }, { lat: 41, lng: 29, radiusM: 5000 });
    expect(partial.failed).toBe(1);
    expect(partial.items).toHaveLength(1);
    const dead = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    await expect(wikidataNearby({ fetch: dead, cache: new MemoryCache() }, { lat: 41, lng: 29, radiusM: 5000 })).rejects.toThrow(/Wikidata/);
    const html = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch;
    await expect(wikidataNearby({ fetch: html, cache: new MemoryCache() }, { lat: 41, lng: 29, radiusM: 5000 })).rejects.toThrow();
  });
});
