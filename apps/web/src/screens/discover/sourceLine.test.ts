import type { SourceId, SourceStatus } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { groupSources, sourceLine } from './model';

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
    const l = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['ok', 40], nominatim: ['ok', 6] }), false, 46)!;
    expect(l).toMatchObject({ tone: 'loading', text: 'Found 46 places · still checking OpenStreetMap…', retry: false });
    expect(sourceLine(mk({ wikipedia: ['ok', 1] }), false, 1)?.text).toBe('Found 1 place · still checking Wikidata and OpenStreetMap…');
  });

  it('OpenStreetMap is pending while either Nominatim or Overpass is; failed only when both are', () => {
    expect(groupSources(mk({ wikipedia: ['ok'], wikidata: ['ok'], nominatim: ['ok', 3], overpass: ['pending'] })).find((g) => g.group === 'osm')?.state).toBe('pending');
    const g = groupSources(mk({ nominatim: ['ok', 3], overpass: ['failed'] })).find((x) => x.group === 'osm')!;
    expect(g).toMatchObject({ state: 'ok', partial: true, count: 3 });
    expect(groupSources(mk({ nominatim: ['failed'], overpass: ['failed'] })).find((x) => x.group === 'osm')?.state).toBe('failed');
    expect(groupSources(mk({ nominatim: ['empty'], overpass: ['empty'] })).find((x) => x.group === 'osm')?.state).toBe('empty');
  });

  it('done: everything answered', () => {
    const l = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['ok', 70], nominatim: ['ok', 40], overpass: ['ok', 12] }), true, 92)!;
    expect(l).toEqual({ tone: 'done', text: '92 places from Wikipedia, Wikidata and OpenStreetMap', retry: false });
    expect(sourceLine(mk({ wikipedia: ['ok', 3], wikidata: ['ok', 20], nominatim: ['empty'], overpass: ['empty'] }), true, 21)?.text).toBe('21 places from Wikipedia and Wikidata');
  });

  it('terminal with gaps: says what is missing and offers Retry', () => {
    const l = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['ok', 70], nominatim: ['ok', 40], overpass: ['failed'] }), true, 100)!;
    expect(l.tone).toBe('warn');
    expect(l.retry).toBe(true);
    expect(l.text).toBe('100 places from Wikipedia, Wikidata and OpenStreetMap — OpenStreetMap is busy right now, so everyday spots like cafés may be missing');
    const w = sourceLine(mk({ wikipedia: ['ok', 8], wikidata: ['failed'], nominatim: ['ok', 4], overpass: ['ok', 1] }), true, 12)!;
    expect(w.text).toContain('Wikidata did not answer in full');
    expect(w.retry).toBe(true);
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
