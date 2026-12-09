import { describe, expect, it } from 'vitest';
import { PhotoFallback } from './chain';
import { aerialFor, tileOf, tileUrl } from './aerial';
import { geoSearchUrl, isUsable, nameMatch, nearbyRadiusM, parseGeoSearch, pickCommons, type CommonsImage } from './commons';
import { acceptOpenverse, isDistinctive, parseOpenverse } from './openverse';

const page = (title: string, lat: number, lng: number, o: { w?: number; h?: number; mime?: string; desc?: string; cats?: string[] } = {}) => ({
  title: `File:${title}`,
  imageinfo: [{ width: o.w ?? 2000, height: o.h ?? 1400, mime: o.mime ?? 'image/jpeg', descriptionurl: `https://commons.wikimedia.org/wiki/File:${title}`, extmetadata: { Artist: { value: '<a href="x">Jane Doe</a>' }, LicenseShortName: { value: 'CC BY 4.0' }, ImageDescription: { value: o.desc ?? '' } } }],
  coordinates: [{ lat, lon: lng }],
  categories: (o.cats ?? []).map((c) => ({ title: `Category:${c}` })),
});
const body = (...pages: object[]) => ({ query: { pages: Object.fromEntries(pages.map((p, i) => [String(i), p])) } });

describe('commons geosearch', () => {
  it('builds a request with radius clamp and parses author/licence', () => {
    expect(geoSearchUrl({ lat: 1, lng: 2 }, 99999)).toContain('ggsradius=10000');
    const [i] = parseGeoSearch(body(page('Eiffel Tower.jpg', 48.8584, 2.2945)));
    expect(i).toMatchObject({ author: 'Jane Doe', license: 'CC BY 4.0', label: 'Eiffel Tower' });
  });
  it('filters junk, small, odd aspect and non-photo mimes', () => {
    const mk = (o: Partial<CommonsImage>): CommonsImage => ({ title: 'File:a.jpg', lat: 0, lng: 0, width: 2000, height: 1400, mime: 'image/jpeg', text: 'a', label: 'a', pageUrl: 'x', ...o });
    expect(isUsable(mk({}))).toBe(true);
    expect(isUsable(mk({ mime: 'image/svg+xml' }))).toBe(false);
    expect(isUsable(mk({ width: 500 }))).toBe(false);
    expect(isUsable(mk({ width: 6000, height: 1000 }))).toBe(false);
    expect(isUsable(mk({ text: 'Map of the old city' }))).toBe(false);
    expect(isUsable(mk({ text: 'Coat of arms' }))).toBe(false);
  });
  it('name match needs identity tokens', () => {
    expect(nameMatch('Grand Bazaar Istanbul', [], 'Grand Bazaar (8396)')).toBeGreaterThan(0);
    expect(nameMatch('Mosque', [], 'A mosque')).toBe(0);
    expect(nameMatch('Starbucks', [], 'Starbucks sign')).toBeGreaterThan(0);
  });
  it('ranks named photos first, else nearby within the category radius, deduping titles', () => {
    const imgs = parseGeoSearch(body(
      page('Blue Mosque Istanbul (1).jpg', 41.0054, 28.9768),
      page('Blue Mosque Istanbul (2).jpg', 41.0054, 28.9768),
      page('Street.jpg', 41.0055, 28.9769),
      page('Far.jpg', 41.02, 28.99),
    ));
    const p = pickCommons(imgs, { name: 'Blue Mosque Istanbul', coords: { lat: 41.0054, lng: 28.9768 }, category: 'culture' });
    expect(p.named).toHaveLength(1);
    const q = pickCommons(imgs, { name: 'Nothing Special', coords: { lat: 41.0054, lng: 28.9768 }, category: 'cafe' });
    expect(q.named).toHaveLength(0);
    expect(q.nearby.map((i) => i.label)).not.toContain('Far');
    expect(nearbyRadiusM('nature')).toBe(300);
    expect(nearbyRadiusM('cafe')).toBe(80);
  });
});

describe('openverse', () => {
  const hit = (title: string, tags: string[]) => parseOpenverse({ results: [{ title, thumbnail: 'https://api.openverse.org/v1/images/1/thumb/', license: 'by', license_version: '2.0', creator: 'Bob', foreign_landing_url: 'https://flickr.com/x', tags: tags.map((name) => ({ name })) }] });
  it('distinctive names only', () => {
    expect(isDistinctive('Starbucks')).toBe(false);
    expect(isDistinctive('Mall of Somewhere')).toBe(true);
  });
  it('accepts a strong name + city match and carries attribution', () => {
    const m = acceptOpenverse(hit('Grand Plaza Mall, Ankara', []), { name: 'Grand Plaza Mall', city: 'Ankara' });
    expect(m).toMatchObject({ source: 'openverse', credit: 'Bob', license: 'CC BY 2.0', creditUrl: 'https://flickr.com/x' });
  });
  it('rejects wrong city, weak names, missing city', () => {
    expect(acceptOpenverse(hit('Grand Plaza Mall, Berlin', []), { name: 'Grand Plaza Mall', city: 'Ankara' })).toBeNull();
    expect(acceptOpenverse(hit('Plaza at night Ankara', []), { name: 'Grand Plaza Mall', city: 'Ankara' })).toBeNull();
    expect(acceptOpenverse(hit('Grand Plaza Mall', []), { name: 'Grand Plaza Mall' })).toBeNull();
  });
});

describe('aerial', () => {
  it('tile math puts the spot inside the tile', () => {
    const t = tileOf({ lat: 0, lng: 0 }, 1);
    expect(t).toMatchObject({ x: 1, y: 1, fx: 0, fy: 0 });
    expect(tileUrl({ z: 17, x: 3, y: 4 })).toMatch(/\/17\/4\/3$/);
  });
  it('skips placeholder tiles by size and falls back to a lower zoom', async () => {
    const seen: string[] = [];
    const f = (async (u: string) => { seen.push(u); return new Response(null, { headers: { 'content-length': u.includes('/18/') ? '2521' : '20000' } }); }) as unknown as typeof fetch;
    const m = await aerialFor({ lat: 48, lng: 2 }, f);
    expect(m.url).toContain('/17/');
    expect(m.kind).toBe('aerial');
    expect(m.credit).toContain('Esri');
    expect(m.focus!.x).toBeGreaterThanOrEqual(0);
  });
});

describe('fallback chain', () => {
  const geo = (...p: object[]) => new Response(JSON.stringify(body(...p)));
  const item = { id: 'a', name: 'Plain Cafe', lat: 10, lng: 10, category: 'cafe' as const };
  it('uses nearby photo flagged, caches per place and batches same-cell places into one request', async () => {
    let n = 0;
    const f = (async () => { n++; return geo(page('Street.jpg', 10.0002, 10.0002)); }) as unknown as typeof fetch;
    const c = new PhotoFallback({ fetch: f, commonsGapMs: 0, apiUserAgent: null });
    const [a, b] = await Promise.all([c.resolve(item, { openverse: false }), c.resolve({ ...item, id: 'b', lat: 10.0003 }, { openverse: false })]);
    expect(a.photoMeta[0]).toMatchObject({ kind: 'nearby', source: 'commons', credit: 'Jane Doe' });
    expect(b.photoMeta[0]?.kind).toBe('nearby');
    await c.resolve(item, { openverse: false });
    expect(n).toBe(1);
  });
  it('falls to aerial when nothing is found, none when aerial is off, incomplete on failure', async () => {
    const f = (async (u: string) => (u.includes('arcgisonline') ? new Response(null, { headers: { 'content-length': '9000' } }) : geo())) as unknown as typeof fetch;
    const c = new PhotoFallback({ fetch: f, commonsGapMs: 0 });
    expect((await c.resolve(item, { openverse: false })).photoMeta[0]?.kind).toBe('aerial');
    expect((await c.resolve({ ...item, id: 'z' }, { openverse: false, aerial: false })).photoMeta).toHaveLength(0);
    const bad = new PhotoFallback({ fetch: (async () => new Response('', { status: 429 })) as unknown as typeof fetch, commonsGapMs: 0, commonsPauseMs: 0 });
    expect((await bad.resolve(item, { openverse: false, aerial: false })).incomplete).toBe(true);
  });
  it('openverse: one request per place, stops after 429, never for plain names', async () => {
    const urls: string[] = [];
    const f = (async (u: string) => { urls.push(u); return u.includes('openverse') ? new Response('', { status: 429 }) : geo(); }) as unknown as typeof fetch;
    const c = new PhotoFallback({ fetch: f, commonsGapMs: 0, openverseGapMs: 0 });
    await c.resolve({ ...item, id: 'p', name: 'Plain' }, { aerial: false });
    expect(c.stats.openverse).toBe(0);
    await c.resolve({ ...item, id: 'q', name: 'Grand Plaza Mall', lat: 50, city: 'X' }, { aerial: false });
    await c.resolve({ ...item, id: 'r', name: 'Another Big Tower', lat: 60, city: 'X' }, { aerial: false });
    expect(c.stats.openverse).toBe(1);
  });
});
