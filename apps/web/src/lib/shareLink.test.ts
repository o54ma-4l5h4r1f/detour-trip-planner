import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { defaultSettings } from '../engine';
import { decodeShare, encodeShare, MAX_URL_CHARS, shareFragmentOf, toCompact, type ShareInput } from './shareLink';
import { TripFileError } from './tripFile';

const mk = (i: number, over: Partial<Place> = {}): Place => ({
  id: `cid:${100 + i}`, name: `Test Place ${i}`, coords: { lat: 41 + i * 0.0021, lng: 28.9 + i * 0.0017 }, coordsSource: 'export',
  mapsUrl: 'x', cid: String(100 + i), category: i % 3 ? 'culture' : 'food', categorySource: 'provider', mustSee: i === 2,
  source: 'import', countryCode: 'TR', city: 'Testanbul', region: 'Test Region', visitMinutes: 45 + i,
  hours: [[{ open: 540, close: 1080 }], [{ open: 540, close: 1080 }], [{ open: 540, close: 1080 }], [{ open: 540, close: 1080 }], [{ open: 540, close: 1080 }], [{ open: 600, close: 1200 }], []],
  ...over,
});
function trip(n = 21, names?: (i: number) => string): ShareInput {
  const places = Array.from({ length: n }, (_, i) => mk(i, names ? { name: names(i) } : {}));
  const ids = places.map((p) => p.id);
  return {
    places: [...places, mk(99, { name: 'Not in plan' })],
    stays: [{ id: 'stay-1', name: 'Home base', coords: { lat: 41.01, lng: 28.95 }, fromNight: 0 }],
    settings: defaultSettings(new Date('2030-01-01'), 'en-US'),
    assignments: [{ placeIds: ids.slice(0, 7), locked: false }, { placeIds: ids.slice(7, 14), locked: true }, { placeIds: ids.slice(14, 20), locked: false }],
    leftover: ids.slice(20),
    dwellOverrides: { [ids[1] as string]: 100 },
  };
}

describe('share link', () => {
  it('round-trips places in the plan, stays, settings, assignments, dwell overrides and must-sees', async () => {
    const t = trip();
    const enc = (await encodeShare(t, 'https://example.org/detour/'))!;
    expect(enc.fragment.startsWith('#t=')).toBe(true);
    expect(enc.compressed).toBe(true);
    const back = await decodeShare(shareFragmentOf(enc.fragment)!);
    expect(back.places).toHaveLength(21); // the unplanned place is not shared
    expect(back.settings).toEqual(t.settings);
    expect(back.stays).toMatchObject([{ name: 'Home base', coords: { lat: 41.01, lng: 28.95 }, fromNight: 0 }]);
    const byId = (id: string) => back.places.find((p) => p.id === id)!;
    const nameOf = (i: number) => back.places.find((p) => p.name === `Test Place ${i}`)!;
    expect(back.assignments.map((a) => [a.locked, a.placeIds.map((id) => byId(id).name)])).toEqual(
      t.assignments.map((a) => [a.locked, a.placeIds.map((id) => t.places.find((p) => p.id === id)!.name)]),
    );
    expect(back.leftover.map((id) => byId(id).name)).toEqual(['Test Place 20']);
    expect(nameOf(2).mustSee).toBe(true);
    expect(nameOf(1).hours).toEqual(t.places[1]!.hours);
    expect(Object.entries(back.dwellOverrides).map(([id, m]) => [byId(id).name, m])).toEqual([['Test Place 1', 100]]);
    expect(back.cities).toEqual({ 'TR|Testanbul': true });
    expect(back.enrich[back.places[0]!.id]).toEqual({ details: 'done', city: 'done' }); // the sender's data is not re-fetched
  });

  it('size of a typical 3-day trip', async () => {
    const enc = (await encodeShare(trip(), 'https://example.github.io/detour-trip-planner/'))!;
    console.log('SHARE_SIZE_CHARS', enc.fragment.length, 'urlChars', enc.urlChars);
    expect(enc.urlChars).toBeLessThan(MAX_URL_CHARS);
    expect(enc.fragment.length).toBeLessThan(6000);
  });

  it('non-Latin names survive', async () => {
    const names = ['مقهى الاختبار', 'Çiçek Test Lokantası', '東京タワー', 'Ünïcödé ☕'];
    const enc = (await encodeShare(trip(8, (i) => names[i % 4] as string)))!;
    const back = await decodeShare(shareFragmentOf(enc.fragment)!);
    expect(new Set(back.places.map((p) => p.name))).toEqual(new Set(names));
  });

  it('nothing to share without a plan', async () => {
    expect(await encodeShare({ ...trip(), assignments: [], leftover: [] })).toBeNull();
    expect(toCompact({ ...trip(), stays: [] })).toBeNull();
  });

  it('JSON-only fallback when CompressionStream is missing', async () => {
    const CS = globalThis.CompressionStream;
    const DS = globalThis.DecompressionStream;
    // @ts-expect-error test: simulate an old browser
    delete globalThis.CompressionStream;
    // @ts-expect-error test
    delete globalThis.DecompressionStream;
    try {
      const enc = (await encodeShare(trip(5)))!;
      expect(enc.compressed).toBe(false);
      expect(enc.fragment.startsWith('#t=j.')).toBe(true);
      expect((await decodeShare(shareFragmentOf(enc.fragment)!)).places).toHaveLength(5);
      // a compressed link cannot be opened there: clear message, no crash
      globalThis.CompressionStream = CS;
      globalThis.DecompressionStream = DS;
      const z = (await encodeShare(trip(5)))!;
      expect(z.compressed).toBe(true);
      globalThis.CompressionStream = undefined as never;
      globalThis.DecompressionStream = undefined as never;
      await expect(decodeShare(shareFragmentOf(z.fragment)!)).rejects.toThrow(/cannot open compressed/);
    } finally {
      globalThis.CompressionStream = CS;
      globalThis.DecompressionStream = DS;
    }
  });

  it('reports links over the limit', async () => {
    const enc = (await encodeShare(trip(3000, (i) => `Place ${i} ${Math.random().toString(36)}`)))!;
    expect(enc.urlChars).toBeGreaterThan(MAX_URL_CHARS);
  });
});

const fail = async (payload: string): Promise<string> => {
  try {
    await decodeShare(payload);
  } catch (e) {
    return e instanceof TripFileError ? e.code : `other:${String(e)}`;
  }
  return 'none';
};
const enc = async (obj: unknown): Promise<string> => {
  const cs = new CompressionStream('deflate-raw');
  const w = cs.writable.getWriter();
  void w.write(new TextEncoder().encode(JSON.stringify(obj)));
  void w.close();
  const b = new Uint8Array(await new Response(cs.readable).arrayBuffer());
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

describe('hostile and corrupt share links', () => {
  it('corrupt, truncated, random and wrong-alphabet input is a typed error', async () => {
    const good = shareFragmentOf((await encodeShare(trip(5)))!.fragment)!;
    expect(await fail(good.slice(0, 40))).not.toBe('none');
    expect(await fail(good.slice(0, 20) + 'AAAA' + good.slice(24))).not.toBe('none');
    expect(await fail('!!!not base64!!!')).toBe('invalid');
    expect(await fail('')).not.toBe('none');
    expect(await fail('j.e30')).toBe('invalid'); // "{}" in the plain format
    expect(await fail('j.' + btoa('{not json'))).toBe('invalid');
    expect(await fail(btoa(String.fromCharCode(...Array.from({ length: 64 }, (_, i) => (i * 37) % 256))).replace(/\+/g, '-').replace(/\//g, '_'))).not.toBe('none');
  });

  it('refuses oversized links and decompression bombs', async () => {
    expect(await fail('A'.repeat(MAX_URL_CHARS * 2 + 1))).toBe('too-large');
    const bomb = await enc({ v: 1, pad: 'a'.repeat(30_000_000) });
    expect(bomb.length).toBeLessThan(100_000);
    expect(await fail(bomb)).toBe('too-large');
  });

  it('wrong version / shape / items are rejected', async () => {
    expect(await fail(await enc({ v: 2, s: {}, st: [], p: [], d: [] }))).toBe('invalid');
    expect(await fail(await enc({ v: 1, s: {}, st: [], p: [null], d: [] }))).toBe('invalid');
    expect(await fail(await enc([1, 2, 3]))).toBe('invalid');
  });

  it('hostile values: bad coordinates, out-of-range plan indexes, proto keys, script names', async () => {
    const base = toCompact(trip(3))!;
    const clone = (f: (c: any) => void): Promise<string> => {
      const c = JSON.parse(JSON.stringify(base));
      f(c);
      return enc(c);
    };
    expect(await fail(await clone((c) => (c.p[0].a = 1e9)))).toBe('invalid');
    expect(await fail(await clone((c) => (c.d[0].push(999))))).toBe('invalid');
    expect(await fail(await clone((c) => (c.s.d = -3)))).toBe('invalid');
    expect(await fail(await clone((c) => (c.s.sd = 'javascript:alert(1)')))).toBe('invalid');
    expect(await fail(await clone((c) => (c.p[0].h = [['x']])))).toBe('invalid');
    expect(await fail(await clone((c) => (c.s.tx = [])))).toBe('invalid');
    const ok = await decodeShare(await clone((c) => {
      c.p[0].n = '<script>alert(1)</script>';
      c.p[0].w = 'javascript:alert(2)';
      c.p[1].w = 'https://safe.example/x';
    }));
    expect(ok.places[0]?.name).toBe('<script>alert(1)</script>');
    expect((ok.places[0] as Place & { website?: string }).website).toBeUndefined();
    expect((ok.places[1] as Place & { website?: string }).website).toBe('https://safe.example/x');
    for (const p of ok.places) expect(p.mapsUrl).toMatch(/^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=-?[\d.]+,-?[\d.]+$/);
  });

  it('shareFragmentOf only accepts #t=', () => {
    expect(shareFragmentOf('#/plan')).toBeNull();
    expect(shareFragmentOf('#t=')).toBeNull();
    expect(shareFragmentOf('#t=abc')).toBe('abc');
  });
});
