import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Place } from '@detour/shared';
import { place } from '../engine/testkit';
import { exportTrip, importTrip } from './tripFile';
import { anyList, listCounts, listOk, listGroup, mergePlaces, pinShape } from './lists';
import { describeProgress, LocateQueue, queueOrder } from './locateQueue';
import { biasCountries, locateThreshold } from './enrichMerge';
import { hexToCid, parseCsv, parseCsvUrl, parseListCsv } from './takeoutCsv';
import { importTakeoutFiles, placesFromCsv, placesFromLabelled } from './takeoutImport';
import { classifyPath, readTakeoutZip, ZipUnsupported } from './zipRead';
import { selectScope } from '../state/selectors';

describe('csv', () => {
  const url = 'https://www.google.com/maps/place/Foo+Cafe/data=!4m2!3m1!1s0x14cab9be92:0xfffffffffffffff1';
  it('both header variants, BOM, CRLF, quoted commas and newlines', () => {
    const a = `﻿Title,Note,URL,Comment\r\n"Foo, Cafe","line1\nline2",${url},c1\r\n\r\n`;
    const [r] = parseListCsv(a);
    expect(r).toMatchObject({ title: 'Foo, Cafe', url });
    expect(r!.note).toBe('line1\nline2\nc1');
    expect(parseListCsv(`Title,Note,URL,Tags,Comment\nX,,${url},tag,\n`)[0]).toMatchObject({ title: 'X', tags: 'tag' });
  });
  it('skips a description line, handles localised headers and unknown ones by content, and empty files', () => {
    expect(parseListCsv(`My list description\nTitle,Note,URL\nA,,${url}\n`)).toHaveLength(1);
    expect(parseListCsv(`Titel,Notiz,URL,Tags\nB,n,${url},\n`)[0]).toMatchObject({ title: 'B', note: 'n' });
    const r = parseListCsv(`Nom?,Rem?,Lien?\nC,hello,${url}\n`);
    expect(r[0]).toMatchObject({ title: 'C', url, note: 'hello' });
    expect(parseListCsv('')).toEqual([]);
    expect(parseListCsv('Title,Note,URL\n')).toEqual([]);
    expect(parseCsv('a,"b""c"\n')).toEqual([['a', 'b"c']]);
  });
  it('hex to decimal cid above 2^63', () => {
    expect(hexToCid('0xfffffffffffffff1')).toBe('18446744073709551601');
    expect(hexToCid('0x1')).toBe('1');
    expect(hexToCid('zz')).toBeUndefined();
    expect(parseCsvUrl(url)).toMatchObject({ ftid: '0x14cab9be92:0xfffffffffffffff1', cid: '18446744073709551601', name: 'Foo Cafe' });
  });
  it('recovers coordinates from URL patterns', () => {
    expect(parseCsvUrl('https://www.google.com/maps/search/41.01,28.97').coords).toEqual({ lat: 41.01, lng: 28.97 });
    expect(parseCsvUrl('https://www.google.com/maps/place/X/@41.02,28.98,17z/data=!3m1').coords).toEqual({ lat: 41.02, lng: 28.98 });
    expect(parseCsvUrl('https://www.google.com/maps/place/X/data=!8m2!3d41.5!4d29.5').coords).toEqual({ lat: 41.5, lng: 29.5 });
    expect(parseCsvUrl('https://www.google.com/maps?q=41.1,29.1').coords).toEqual({ lat: 41.1, lng: 29.1 });
    expect(parseCsvUrl('https://www.google.com/maps/search/Some+Place+Name')).toMatchObject({ name: 'Some Place Name' });
    expect(parseCsvUrl('')).toEqual({});
  });
  it('rows become places with lists, notes and ids', () => {
    const { places } = placesFromCsv(`Title,Note,URL\nWith cid,"<b>hi</b>",${url}\nBy coords,,"https://www.google.com/maps/search/1.5,2.5"\nName only,,\n`, 'Want to go');
    expect(places.map((p) => p.id.split(':')[0])).toEqual(['cid', 'll', 'nm']);
    expect(places[0]).toMatchObject({ lists: ['Want to go'], note: '<b>hi</b>', cid: '18446744073709551601' });
    expect(places[1]!.coordsSource).toBe('url');
    expect(places[2]!.coords).toBeNull();
  });
});

function zip(entries: Array<{ name: string; data: string; deflate: boolean }>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const e of entries) {
    const raw = Buffer.from(e.data);
    const body = e.deflate ? deflateRawSync(raw) : raw;
    const name = Buffer.from(e.name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(e.deflate ? 8 : 0, 8);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(e.deflate ? 8 : 0, 10);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(off, 42);
    parts.push(lh, name, body);
    central.push(ch, name);
    off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, end]));
}

describe('zip reader', () => {
  const csv = 'Title,Note,URL\nA,,https://www.google.com/maps/search/1,2\n';
  it('reads stored and deflate entries anywhere, ignores everything else', async () => {
    const z = zip([
      { name: 'Takeout/Saved/Want to go.csv', data: csv, deflate: true },
      { name: 'Takeout/Saved/Favourite places.csv', data: csv, deflate: false },
      { name: 'Takeout/Maps (your places)/Saved Places.json', data: '{"type":"FeatureCollection","features":[]}', deflate: true },
      { name: 'Takeout/Maps (your places)/Labeled places.json', data: '{}', deflate: false },
      { name: 'Takeout/Chrome/History.json', data: 'SECRET', deflate: true },
      { name: 'Takeout/Other/stuff.csv', data: 'x', deflate: false },
    ]);
    const files = await readTakeoutZip(z);
    expect(files.map((f) => `${f.kind}:${f.list ?? ''}`).sort()).toEqual(['labelled:', 'list:Favourite places', 'list:Want to go', 'starred:']);
    expect(files.find((f) => f.list === 'Want to go')!.text).toBe(csv);
    expect(files.some((f) => f.text === 'SECRET')).toBe(false);
  });
  it('unsupported method and non-zip give clear errors', async () => {
    const z = zip([{ name: 'Saved/a.csv', data: 'x', deflate: false }]);
    const v = new DataView(z.buffer);
    v.setUint16(z.length - 22 - 46 - 'Saved/a.csv'.length + 10, 12, true); // central directory method -> bzip2
    await expect(readTakeoutZip(z)).rejects.toBeInstanceOf(ZipUnsupported);
    await expect(readTakeoutZip(new Uint8Array(40))).rejects.toThrow(/zip/);
    expect(classifyPath('x/Labelled places.json')?.kind).toBe('labelled');
  });
});

describe('import + merge across lists', () => {
  const starred = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [28.97, 41.01] }, properties: { google_maps_url: 'http://maps.google.com/?cid=18446744073709551601', location: { name: 'Foo Cafe', country_code: 'TR' } } }] });
  it('same cid on two lists is one place with both lists and notes', () => {
    const r = importTakeoutFiles([
      { kind: 'starred', text: starred },
      { kind: 'list', list: 'Want to go', text: `Title,Note,URL\nFoo Cafe,must try,https://www.google.com/maps/place/Foo/data=!1s0x1:0xfffffffffffffff1\nOther,,\n` },
      { kind: 'list', list: 'Travel plans', text: `Title,Note,URL\nOther,,\n` },
    ]);
    const foo = r.places.find((p) => p.cid === '18446744073709551601')!;
    expect(foo.lists).toEqual(['Starred', 'Want to go']);
    expect(foo.note).toBe('must try');
    expect(r.unresolved).toHaveLength(1);
    expect(r.unresolved[0]!.lists).toEqual(['Want to go', 'Travel plans']);
    expect(r.stats.duplicatesRemoved).toBeGreaterThan(0);
  });
  it('merging into the session unites lists and never duplicates', () => {
    const a = placesFromCsv('Title,Note,URL\nX,,"https://www.google.com/maps/search/1.5,2.5"\n', 'A').places;
    const b = placesFromCsv('Title,Note,URL\nX,,"https://www.google.com/maps/search/1.5,2.5"\nY,,\n', 'B').places;
    const m = mergePlaces(a, b);
    expect(m.places).toHaveLength(1);
    expect(m.places[0]!.lists).toEqual(['A', 'B']);
    expect(m.unresolved).toHaveLength(1);
    expect(m.duplicates).toBe(1);
  });
  it('different cids with the same name and position stay apart', () => {
    const p = (cid: string): Place => ({ ...place('x', 1, 1), id: `cid:${cid}`, cid, name: 'Same' });
    expect(mergePlaces([p('1')], [p('2')]).places).toHaveLength(2);
  });
  it('labelled places', () => {
    const ps = placesFromLabelled({ features: [{ geometry: { coordinates: [10, 20] }, properties: { name: 'Home', address: 'Somewhere 1' } }, { geometry: { coordinates: [0, 0] }, properties: { name: 'Zero' } }] });
    expect(ps).toHaveLength(1);
    expect(ps[0]!.lists).toEqual(['Labelled: Home']);
    expect(listGroup('Labelled: Home')).toBe('Labelled');
  });
});

describe('list filter scope', () => {
  const mk = (id: string, lists: string[], extra: Partial<Place> = {}): Place => ({ ...place(id, 40, 10), countryCode: 'AA', city: 'T', lists, ...extra });
  const places = [mk('a', ['Starred']), mk('b', ['Want to go']), mk('c', ['Starred', 'Want to go']), mk('d', [], { source: 'discover' })];
  const base = { places, countries: { AA: true }, cities: { 'AA|T': true }, cats: {} };
  it('no list selected = everything; selection is OR over lists; Discover additions always pass', () => {
    expect(selectScope({ ...base, lists: {} })).toHaveLength(4);
    expect(selectScope({ ...base, lists: { Starred: true } }).map((p) => p.id)).toEqual(['a', 'c', 'd']);
    expect(selectScope({ ...base, lists: { Starred: true, 'Want to go': true } })).toHaveLength(4);
    expect(anyList({ x: false })).toBe(false);
    expect(listOk({ Starred: true }, { lists: ['Labelled: Home'], source: 'import' })).toBe(false);
  });
  it('counts and pin shapes', () => {
    expect(listCounts(places)).toEqual([{ name: 'Starred', count: 2 }, { name: 'Want to go', count: 2 }]);
    expect(pinShape({ lists: ['Starred'] })).toBe('');
    expect(pinShape({ lists: ['Starred', 'Want to go'] })).toBe('lw');
    expect(pinShape({ lists: ['My trip'] })).toBe('lo');
  });
});

describe('trip file lists and notes', () => {
  const base = () => {
    const p: Place = { ...place('a', 40, 10), countryCode: 'AA', city: 'T', lists: ['Starred', 'Want to go'], note: 'hello' };
    return { places: [p], unresolved: [], countries: { AA: true }, cities: { 'AA|T': true }, cats: {}, lists: { Starred: true }, stays: [], settings: undefined as never, assignments: [], leftover: [], dwellOverrides: {}, enrich: {}, stayCandidates: [], manualEdits: false, importStats: null };
  };
  it('round-trips lists, notes and the list selection', () => {
    const f = exportTrip({ ...base(), settings: exportSettings() });
    const t = importTrip(JSON.parse(JSON.stringify(f)));
    expect(t.places[0]!.lists).toEqual(['Starred', 'Want to go']);
    expect(t.places[0]!.note).toBe('hello');
    expect(t.lists).toEqual({ Starred: true });
  });
  it('rejects hostile or oversized values and cleans control characters', () => {
    const f = JSON.parse(JSON.stringify(exportTrip({ ...base(), settings: exportSettings() })));
    f.places[0].lists = ['__proto__'];
    expect(() => importTrip(f)).toThrow();
    f.places[0].lists = 'nope';
    expect(() => importTrip(f)).toThrow();
    f.places[0].lists = ['ok\u0000<script>'];
    f.places[0].note = 'x'.repeat(5000);
    expect(() => importTrip(f)).toThrow();
    f.places[0].note = 'a\u0000b<img onerror=1>';
    const t = importTrip(f);
    expect(t.places[0]!.lists![0]).not.toMatch(/[\u0000<>]/);
    expect(t.places[0]!.note).toBe('ab<img onerror=1>');
    f.selection.lists = { __proto__: true };
    f.selection.lists = JSON.parse('{"__proto__":true}');
    expect(() => importTrip(f)).toThrow();
  });
});
function exportSettings() {
  return { days: 2, startDate: '2030-01-01', leaveTime: 540, backBy: 1260, walkLimitMin: 20, pace: 'balanced' as const, mealBreaks: true, transportBudget: null, currency: 'USD', taxi: { base: 1, perKm: 1, perMin: 1, minimum: 1 } };
}

describe('locating queue', () => {
  const mkq = (o: { allowed?: boolean; budget?: number; chunk?: number } = {}) => {
    const st = { fed: [] as string[][], cancelled: [] as string[][], allowed: o.allowed ?? true };
    const q = new LocateQueue({ feed: (ids) => st.fed.push(ids), cancel: (ids) => st.cancelled.push(ids), allowed: () => st.allowed, chunk: o.chunk ?? 2, budget: o.budget ?? 100 });
    return { q, st };
  };
  it('prioritises the chosen lists in their order, once per place', () => {
    const u = [{ id: '1', lists: ['B'] }, { id: '2', lists: ['A'] }, { id: '3', lists: ['A', 'B'] }, { id: '4', lists: ['C'] }];
    expect(queueOrder(u, ['A', 'B'])).toEqual(['2', '3', '1']);
    expect(queueOrder(u, [])).toEqual(['1', '2', '3', '4']);
  });
  it('feeds chunk by chunk as names settle, with progress and ETA', () => {
    const { q, st } = mkq();
    q.start(['1', '2', '3', '4', '5']);
    expect(st.fed).toEqual([['1', '2']]);
    q.settled(['1']);
    expect(st.fed).toHaveLength(1); // waits for the chunk to end
    q.settled(['2']);
    expect(st.fed[1]).toEqual(['3', '4']);
    const s = q.getSnapshot();
    expect(s).toMatchObject({ status: 'running', total: 5, done: 2, remaining: 3 });
    expect(describeProgress(s)).toMatch(/Locating 3 of 5 · under a minute left/);
    q.settled(['3', '4']);
    q.settled(['5']);
    expect(q.getSnapshot().status).toBe('done');
  });
  it('pause hands unstarted names back and resume keeps the order; stop clears', () => {
    const { q, st } = mkq();
    q.start(['1', '2', '3']);
    q.pause();
    expect(st.cancelled[st.cancelled.length - 1]).toEqual(['1', '2']);
    expect(q.getSnapshot().status).toBe('paused');
    q.resume();
    expect(st.fed[1]).toEqual(['1', '2']);
    q.stop();
    expect(q.getSnapshot()).toMatchObject({ status: 'idle', remaining: 0 });
  });
  it('budget stops a long run until Continue; the consent gate blocks and releases', () => {
    const { q, st } = mkq({ budget: 2 });
    q.start(['1', '2', '3']);
    q.settled(['1', '2']);
    expect(q.getSnapshot().status).toBe('budget');
    expect(st.fed).toHaveLength(1);
    q.resume();
    expect(st.fed[1]).toEqual(['3']);
    const g = mkq({ allowed: false });
    g.q.start(['1']);
    expect(g.q.getSnapshot().status).toBe('blocked');
    expect(g.st.fed).toHaveLength(0);
    g.st.allowed = true;
    g.q.gate();
    expect(g.st.fed).toHaveLength(1);
  });
});

describe('disambiguation', () => {
  it('biases to the user countries and demands more confidence abroad', () => {
    const located = [{ countryCode: 'TR', coords: { lat: 1, lng: 1 } }, { countryCode: 'TR', coords: { lat: 1, lng: 1 } }, { countryCode: 'DE', coords: { lat: 1, lng: 1 } }, { countryCode: 'US', coords: null }];
    expect(biasCountries(located)).toEqual(['TR', 'DE']);
    const known = new Set(['TR', 'DE']);
    expect(locateThreshold(known, { countryCode: 'TR' })).toBe(0.5);
    expect(locateThreshold(known, { countryCode: 'US' })).toBe(0.6);
    expect(locateThreshold(new Set(), { countryCode: 'US' })).toBe(0.5);
  });
});
