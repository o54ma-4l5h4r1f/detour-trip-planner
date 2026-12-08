import { MockPlacesProvider, CompositePlacesProvider, type PlaceDetails, type PlacesProvider } from '@detour/providers';
import { afterEach, describe, expect, it } from 'vitest';
import { det } from '../screens/discover/testkit';
import { creditFromUrl, getPlaces, resolvePhotos, seedOfCandidate, setPlaces } from './places';

afterEach(() => setPlaces(null));

describe('places provider', () => {
  it('is the Wikipedia + Wikidata + OpenStreetMap composite by default, never the mock, and has the OSM capabilities', () => {
    const p = getPlaces();
    expect(p).toBeInstanceOf(CompositePlacesProvider);
    expect(p.mock).toBe(false);
    expect(p.capabilities).toEqual({ ratings: false, price: false, popularTimes: false, photos: true });
  });
});

describe('photo credits', () => {
  it('names the Commons file page', () => {
    expect(creditFromUrl('https://commons.wikimedia.org/wiki/Special:FilePath/A_b.jpg?width=800')).toBe('https://commons.wikimedia.org/wiki/File:A_b.jpg');
    expect(creditFromUrl('https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A_b.jpg/320px-A_b.jpg')).toBe('https://commons.wikimedia.org/wiki/File:A_b.jpg');
    expect(creditFromUrl('https://example.test/x.jpg')).toBeUndefined();
  });
});

function fakeOsm(photos: { photos: string[]; photoCredits: string[] }, onCall?: () => void): PlacesProvider {
  const base = new MockPlacesProvider();
  return Object.assign(Object.create(base) as PlacesProvider, {
    mock: false,
    capabilities: { ratings: false, price: false, popularTimes: false, photos: true },
    photoUrl: (r: string, w: number) => `${r.replace(/width=\d+/, `width=${w}`)}`,
    photosFor: async () => (onCall?.(), photos),
    details: async () => null as PlaceDetails | null,
  });
}
const F = (n: string) => `https://commons.wikimedia.org/wiki/Special:FilePath/${n}.jpg?width=800`;

describe('resolvePhotos', () => {
  it('uses what the place carries and only asks the provider when it must', async () => {
    let calls = 0;
    setPlaces(fakeOsm({ photos: [F('Two'), F('Three')], photoCredits: [] }, () => calls++));
    const d = det({ name: 'Photo Place A', photos: [F('One')], photoCredits: ['https://commons.wikimedia.org/wiki/File:One.jpg'], wikidata: 'Q1' });
    const one = await resolvePhotos(seedOfCandidate(d), 120);
    expect(one).toEqual([{ url: F('One').replace('800', '120'), credit: 'https://commons.wikimedia.org/wiki/File:One.jpg' }]);
    expect(calls).toBe(0);
    const all = await resolvePhotos(seedOfCandidate(d), 800, { all: true });
    expect(all.map((p) => p.url)).toEqual([F('One'), F('Two'), F('Three')]);
    expect(all[1]?.credit).toBe('https://commons.wikimedia.org/wiki/File:Two.jpg'); // derived from the URL
    expect(calls).toBe(1);
  });
  it('a place without any Wikimedia link has no photos: nothing is invented', async () => {
    setPlaces(fakeOsm({ photos: [F('Never')], photoCredits: [] }));
    expect(await resolvePhotos(seedOfCandidate(det({ name: 'Photo Place B' })), 120)).toEqual([]);
  });
  it('never rejects', async () => {
    const p = fakeOsm({ photos: [], photoCredits: [] });
    (p as unknown as { photosFor: () => Promise<never> }).photosFor = () => Promise.reject(new Error('down'));
    setPlaces(p);
    expect(await resolvePhotos(seedOfCandidate(det({ name: 'Photo Place C', wikidata: 'Q3' })), 120)).toEqual([]);
  });
});
