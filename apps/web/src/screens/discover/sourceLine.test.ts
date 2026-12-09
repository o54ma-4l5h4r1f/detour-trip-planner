import type { SourceId, SourceStatus } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { groupSources, resultsHeading, sourceLine, THIN_NOTE } from './model';

const mk = (s: Partial<Record<SourceId, [SourceStatus['state'], number?, boolean?]>>): SourceStatus[] =>
  (['wikipedia', 'wikidata', 'nominatim', 'overpass'] as const).map((id) => {
    const [state = 'pending', count = 0, partial = false] = s[id] ?? [];
    return { id, state, count, partial, firstMs: null, endMs: null };
  });

describe('source line', () => {
  it('no sources (legacy providers): nothing to say', () => {
    expect(sourceLine([], false, 0)).toBeNull();
  });

  it('loading: names what is still pending, with the count so far', () => {
    expect(sourceLine(mk({}), false, 0)).toMatchObject({ tone: 'loading', text: 'Searching Wikipedia, Wikidata and OpenStreetMap…' });
    const l = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['ok', 40], nominatim: ['pending'] }), false, 46)!;
    expect(l).toMatchObject({ tone: 'loading', text: 'Found 46 places · still loading more…', retry: false });
    expect(sourceLine(mk({ wikipedia: ['ok', 1] }), false, 1)?.text).toBe('Found 1 place · still loading more…');
  });

  it('Overpass is a bonus: it never decides pending, failed or partial of OpenStreetMap', () => {
    const osm = (x: Parameters<typeof mk>[0]) => groupSources(mk(x)).find((g) => g.group === 'osm')!;
    expect(osm({ wikipedia: ['ok'], wikidata: ['ok'], nominatim: ['ok', 3], overpass: ['pending'] }).state).toBe('ok');
    expect(osm({ nominatim: ['ok', 3], overpass: ['failed'] })).toMatchObject({ state: 'ok', partial: false, count: 3 });
    expect(osm({ nominatim: ['failed'], overpass: ['ok', 5] }).state).toBe('failed');
    expect(osm({ nominatim: ['empty'], overpass: ['ok', 4] }).state).toBe('ok');
    expect(osm({ nominatim: ['empty'], overpass: ['empty'] }).state).toBe('empty');
  });

  it('done: everything answered', () => {
    const l = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['ok', 70], nominatim: ['ok', 40], overpass: ['ok', 12] }), true, 92)!;
    expect(l).toEqual({ tone: 'done', text: 'Sources: Wikipedia, Wikidata and OpenStreetMap', retry: false });
    expect(sourceLine(mk({ wikipedia: ['ok', 3], wikidata: ['ok', 20], nominatim: ['empty'], overpass: ['empty'] }), true, 21)?.text).toBe('Sources: Wikipedia and Wikidata');
  });

  it('a failed Overpass alone is no gap: the quiet caption stays', () => {
    const l = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['ok', 70], nominatim: ['ok', 40], overpass: ['failed'] }), true, 100, { everydayCoverage: 'good' })!;
    expect(l).toEqual({ tone: 'done', text: 'Sources: Wikipedia, Wikidata and OpenStreetMap', retry: false });
  });

  it('the amber note appears only for thin everyday coverage or a failed non-bonus source', () => {
    const ok = mk({ wikipedia: ['ok', 8], wikidata: ['ok', 70], nominatim: ['ok', 4], overpass: ['failed'] });
    const thin = sourceLine(ok, true, 82, { everydayCoverage: 'thin' })!;
    expect(thin).toEqual({ tone: 'warn', text: THIN_NOTE, retry: true });
    const w = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['failed'], nominatim: ['ok', 40], overpass: ['ok', 1] }), true, 49, { everydayCoverage: 'good' })!;
    expect(w).toMatchObject({ tone: 'warn', retry: true });
    expect(w.text).toContain('Wikidata did not answer in full');
    // a source still pending at the end is treated as not answered
    expect(sourceLine(mk({ wikipedia: ['ok', 2], wikidata: ['ok', 20], nominatim: ['pending'], overpass: ['pending'] }), true, 20)?.tone).toBe('warn');
  });

  it('nothing found: an error when sources failed, a plain statement when they did not', () => {
    expect(sourceLine(mk({ wikipedia: ['failed'], wikidata: ['failed'], nominatim: ['failed'], overpass: ['failed'] }), true, 0)).toEqual({
      tone: 'error',
      text: 'Could not reach Wikipedia, Wikidata and OpenStreetMap right now.',
      retry: true,
    });
    expect(sourceLine(mk({ wikipedia: ['empty'], wikidata: ['empty'], nominatim: ['empty'], overpass: ['empty'] }), true, 0)).toMatchObject({ tone: 'done', retry: false });
  });
});

describe('results heading', () => {
  it('says how many are hidden by filters, never a bare "5 places" next to a larger total', () => {
    expect(resultsHeading(5, 161, false)).toEqual({ text: 'Showing 5 of 161 places · filters on', filtered: true });
    expect(resultsHeading(161, 161, false)).toEqual({ text: '161 places', filtered: false });
    expect(resultsHeading(0, 12, false)).toEqual({ text: 'Showing 0 of 12 places · filters on', filtered: true });
    expect(resultsHeading(1, 1, false).text).toBe('1 place');
    expect(resultsHeading(0, 0, true).text).toBe('Searching…');
  });
});
