import { CATEGORIES, mapsUrlFor, type Place } from '@detour/shared';

const HUBS: Array<{ cc: string; city: string; lat: number; lng: number; spread: number }> = [
  { cc: 'TR', city: 'Istanbul', lat: 41.01, lng: 28.97, spread: 0.12 },
  { cc: 'TR', city: 'Bursa', lat: 40.19, lng: 29.06, spread: 0.08 },
  { cc: 'TR', city: 'Antalya', lat: 36.89, lng: 30.7, spread: 0.1 },
  { cc: 'MY', city: 'Kuala Lumpur', lat: 3.14, lng: 101.69, spread: 0.1 },
  { cc: 'MY', city: 'Penang', lat: 5.41, lng: 100.33, spread: 0.06 },
  { cc: 'MY', city: 'Ipoh', lat: 4.6, lng: 101.08, spread: 0.07 },
  { cc: 'JO', city: 'Amman', lat: 31.95, lng: 35.93, spread: 0.1 },
  { cc: 'JO', city: 'Petra', lat: 30.33, lng: 35.44, spread: 0.05 },
  { cc: 'QA', city: 'Doha', lat: 25.29, lng: 51.53, spread: 0.08 },
];

function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic fake dataset for performance checks (dev only). */
export function syntheticPlaces(n: number): Place[] {
  const r = rng(42);
  const out: Place[] = [];
  for (let i = 0; i < n; i++) {
    const h = HUBS[Math.floor(r() * HUBS.length)]!;
    const g = (r() + r() + r() - 1.5) / 1.5;
    const g2 = (r() + r() + r() - 1.5) / 1.5;
    const coords = { lat: h.lat + g * h.spread, lng: h.lng + g2 * h.spread * 1.3 };
    out.push({
      id: `ll:${coords.lat.toFixed(5)},${coords.lng.toFixed(5)}`,
      name: `Synthetic place ${i + 1}`,
      address: `${i + 1} Test Street, ${h.city}`,
      countryCode: h.cc,
      city: h.city,
      coords,
      coordsSource: 'export',
      mapsUrl: mapsUrlFor({ coords }),
      category: CATEGORIES[i % CATEGORIES.length]!,
      categorySource: 'guess',
      mustSee: i % 23 === 0,
      source: 'import',
    });
  }
  return out;
}
