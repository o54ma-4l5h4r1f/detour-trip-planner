import { describe, expect, it } from 'vitest';
import { at, det, hours, saved } from '../../screens/discover/testkit';
import { googleMapsFor, safeUrl, sheetFromCandidate, sheetFromSaved, wikipediaUrl } from './sheetModel';

describe('sheet model', () => {
  it('candidates link to Google Maps by coordinates', () => {
    const d = det({ name: 'Lookout', coords: { lat: 41.5, lng: 29.25 }, website: 'museum.example.test', wikipedia: 'en:Old Lookout', popularity: 55 });
    const s = sheetFromCandidate({ ...d, coords: d.coords! });
    expect(s.mapsUrl).toBe('https://www.google.com/maps/search/?api=1&query=41.5,29.25');
    expect(s).toMatchObject({ saved: false, added: false, popularity: 55, wikipedia: 'en:Old Lookout', photoByDetails: false });
  });
  it('saved places keep their own link, flag where they came from, and borrow details from the result list', () => {
    const p = saved({ id: 'cid:5', name: 'Home Cafe', mapsUrl: 'https://www.google.com/maps?cid=5', mustSee: true, category: 'cafe', hours: hours(480, 1200), coords: at(1) });
    const s = sheetFromSaved({ ...p, coords: p.coords! });
    expect(s).toMatchObject({ saved: true, fromList: true, added: false, mustSee: true, mapsUrl: 'https://www.google.com/maps?cid=5', indoor: true, photoByDetails: true });
    const added = sheetFromSaved({ ...p, coords: p.coords!, source: 'discover', photos: ['https://commons.wikimedia.org/wiki/Special:FilePath/A.jpg?width=800'] }, det({ name: 'Home Cafe', popularity: 33, website: 'https://x.example.test' }));
    expect(added).toMatchObject({ added: true, fromList: false, popularity: 33, website: 'https://x.example.test', photoByDetails: false });
    expect(added.photo.photos).toHaveLength(1);
  });
  it('links are http(s) only', () => {
    expect(safeUrl('https://a.example.test/x')).toBe('https://a.example.test/x');
    expect(safeUrl('a.example.test')).toBe('https://a.example.test/');
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl(undefined)).toBeNull();
    expect(wikipediaUrl('en:Old Lookout')).toBe('https://en.wikipedia.org/wiki/Old_Lookout');
    expect(wikipediaUrl('nonsense')).toBeNull();
    expect(googleMapsFor({ lat: 1, lng: 2 })).toContain('query=1,2');
  });
});
