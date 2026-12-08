import {
  CATEGORIES,
  CATEGORY_LABEL,
  DEFAULT_VISIT_MIN,
  haversineM,
  mapsUrlFor,
  type Category,
  type HoursInterval,
  type WeeklyHours,
} from '@detour/shared';
import { fnv1a, rng, ProviderError } from '../core';
import {
  isIndoor,
  matchesFilters,
  type NearbyQuery,
  type PlaceDetails,
  type PlaceRef,
  type PlacesProvider,
} from './types';

// ---------- name -> category ----------

const KEYWORDS: [Category, string[]][] = [
  ['stay', ['hotel', 'hostel', ' inn', 'resort', 'guesthouse', 'guest house', 'lodge', 'b&b']],
  ['transport', ['station', 'airport', 'terminal', 'tram', 'bus ', 'depot', 'metro', ' hub']],
  ['cafe', ['café', 'cafe', 'coffee', 'bakery', 'tea house', 'roaster', 'patisserie']],
  ['food', ['restaurant', 'bistro', 'trattoria', 'grill', 'pizzeria', 'diner', 'kitchen', 'sushi', 'ramen', 'noodle', 'taverna', 'steakhouse', 'bar &', ' pub']],
  ['activity', ['aquarium', 'zoo', 'kayak', 'climbing', 'spa', 'tour', 'rental', 'amusement', 'theme park']],
  ['viewpoint', ['viewpoint', 'lookout', 'overlook', 'view', 'terrace', 'panorama', 'observation']],
  ['shopping', ['market', 'mall', 'shop', 'store', 'bazaar', 'boutique', 'antique', 'souvenir']],
  ['water', ['beach', 'lake', 'harbour', 'harbor', 'bay', 'river', 'waterfall', 'island', 'pier', 'promenade', 'pool']],
  ['culture', ['museum', 'gallery', 'temple', 'church', 'cathedral', 'castle', 'palace', 'mosque', 'shrine', 'monument', 'theatre', 'theater', 'old town', 'ruins']],
  ['nature', ['park', 'garden', 'forest', 'trail', 'hike', 'mountain', 'peak', 'reserve', 'nature', 'meadow']],
];

export function categoryFromName(name: string): Category {
  const n = ` ${name.toLowerCase()} `;
  for (const [cat, words] of KEYWORDS) if (words.some((w) => n.includes(w))) return cat;
  return 'other';
}

// ---------- synthetic names for nearby() ----------

export const MOCK_NAMES: Record<Category, string[]> = {
  food: ['Corner Bistro', 'Old Town Trattoria', 'Riverside Grill', 'Lantern Noodle House', 'Market Hall Kitchen'],
  cafe: ['Old Town Café', 'Morning Bean Café', 'Corner Coffee Roasters', 'Garden Tea House', "Baker's Café"],
  viewpoint: ['Harbour Viewpoint', 'Hilltop Lookout', 'Sunset Terrace', 'Cathedral Tower View', 'Panorama Point'],
  nature: ['Central Park', 'Botanical Garden', 'Pine Forest Trail', 'Meadow Reserve', 'Ridge Nature Walk'],
  water: ['Town Beach', 'Lakeside Promenade', "Fishermen's Pier", 'Old Harbour', 'Waterfall Pool'],
  culture: ['City Museum', 'Old Town Gallery', 'St. Mary Cathedral', 'Castle Ruins', 'Folk Art Theatre'],
  shopping: ['Central Market', 'Artisan Bazaar', 'Riverside Mall', 'Antique Row', 'Craft Boutique'],
  activity: ['Aquarium', 'Kayak Rental', 'Climbing Park', 'Spa & Baths', 'City Bike Tour'],
  transport: ['Central Station', 'Ferry Terminal', 'Tram Hub', 'Bus Depot'],
  stay: ['Harbour Hotel', 'Old Town Hostel', 'Garden Inn', 'Seaside Resort'],
  other: ['Visitor Centre', 'Local Info Point'],
};

// ---------- generation ----------

const hex8 = (n: number): string => n.toString(16).padStart(8, '0');
const mins = (h: number, m = 0): number => h * 60 + m;

function hoursFor(cat: Category): WeeklyHours {
  const daily = (open: number, close: number): HoursInterval[] => [{ open, close }];
  const week = (f: (d: number) => HoursInterval[]): WeeklyHours =>
    [f(0), f(1), f(2), f(3), f(4), f(5), f(6)];
  switch (cat) {
    case 'food':
      return week(() => daily(mins(11), mins(23)));
    case 'cafe':
      return week(() => daily(mins(8), mins(22)));
    case 'culture':
      return week((d) => (d === 1 ? [] : daily(mins(9), mins(17))));
    case 'viewpoint':
    case 'nature':
    case 'water':
    case 'transport':
    case 'stay':
      return week(() => daily(0, 1440));
    case 'shopping':
      return week(() => daily(mins(10), mins(22)));
    case 'activity':
      return week(() => daily(mins(9), mins(18)));
    default:
      return week(() => daily(mins(9), mins(18)));
  }
}

const PRICE: Record<Category, [number, number]> = {
  food: [1, 3],
  cafe: [1, 2],
  viewpoint: [0, 0],
  nature: [0, 0],
  water: [0, 0],
  culture: [0, 2],
  shopping: [1, 3],
  activity: [1, 3],
  transport: [0, 1],
  stay: [2, 4],
  other: [0, 1],
};

/** Hour-of-day popularity peaks (hour, weight) per category. */
const PEAKS: Record<Category, [number, number][]> = {
  food: [[13, 1], [20, 1]],
  cafe: [[10, 1], [16, 0.7]],
  viewpoint: [[11, 0.8], [18, 1]],
  nature: [[11, 1], [15, 0.9]],
  water: [[14, 1], [17, 0.8]],
  culture: [[11, 0.9], [15, 1]],
  shopping: [[13, 0.8], [18, 1]],
  activity: [[12, 0.9], [15, 1]],
  transport: [[8, 1], [17, 1]],
  stay: [[9, 0.6], [20, 0.6]],
  other: [[12, 1]],
};

function popularTimes(cat: Category, hours: WeeklyHours, r: () => number): number[][] {
  const out: number[][] = [];
  for (let d = 0; d < 7; d++) {
    const dayMul = d === 0 || d === 6 ? 1 : 0.8;
    const open = hours[d] ?? [];
    const row: number[] = [];
    for (let h = 0; h < 24; h++) {
      const isOpen = open.some((i) => h * 60 >= i.open && h * 60 < i.close);
      if (!isOpen) {
        row.push(0);
        continue;
      }
      let v = 0.08;
      for (const [ph, w] of PEAKS[cat]) v += w * Math.exp(-(((h - ph) / 2.5) ** 2));
      v = v * dayMul * (0.9 + r() * 0.2);
      row.push(Math.max(0, Math.min(100, Math.round(v * 100))));
    }
    out.push(row);
  }
  return out;
}

export interface BuildInput {
  name: string;
  coords: { lat: number; lng: number } | null;
  /** Identity hint used when no coordinates are known. */
  idHint?: string;
  category?: Category;
}

export function buildMockPlace(inp: BuildInput): PlaceDetails {
  const { name, coords } = inp;
  const key = coords
    ? `${name}|${coords.lat.toFixed(5)}|${coords.lng.toFixed(5)}`
    : `${name}|${inp.idHint ?? ''}`;
  const seed = fnv1a(key);
  const r = rng(seed);
  const category = inp.category ?? categoryFromName(name);
  const hours = hoursFor(category);
  const [pLo, pHi] = PRICE[category];
  const base = DEFAULT_VISIT_MIN[category];
  const photoCount = 3 + Math.floor(r() * 3);
  const rating = Math.round((3.6 + r() * 1.3) * 10) / 10;
  const ratingCount = 20 + Math.floor(r() ** 2 * 6000);
  const priceLevel = pLo + Math.floor(r() * (pHi - pLo + 1));
  const visitMinutes = base === 0 ? 0 : Math.max(5, Math.round((base * (0.8 + r() * 0.5)) / 5) * 5);
  const streetNo = 1 + Math.floor(r() * 120);
  const place: PlaceDetails = {
    placeId: `mock:${hex8(seed)}`,
    name,
    address: coords ? `${streetNo} Mock Street (synthetic address)` : '',
    coords,
    category,
    providerTypes: [`mock_${category}`],
    rating,
    ratingCount,
    priceLevel,
    hours,
    visitMinutes,
    popularTimes: popularTimes(category, hours, r),
    photos: Array.from({ length: photoCount }, (_, i) => `mock-${category}-${hex8(seed)}-${i}`),
    indoor: isIndoor(category),
    mapsUrl: mapsUrlFor({ coords, name }),
    resolved: coords !== null,
    mock: true,
  };
  return place;
}

const M_PER_DEG = 111320;

export class MockPlacesProvider implements PlacesProvider {
  readonly mock = true;
  readonly capabilities = { ratings: true, price: true, popularTimes: true, photos: true } as const;

  async details(ref: PlaceRef): Promise<PlaceDetails | null> {
    const hasCoords = typeof ref.lat === 'number' && typeof ref.lng === 'number';
    const name = ref.name?.trim() || (ref.placeId ?? ref.cid ?? ref.ftid ?? '').trim();
    if (!name) return null;
    const p = buildMockPlace({
      name: ref.name?.trim() || `Place ${hex8(fnv1a(name)).slice(0, 4)}`,
      coords: hasCoords ? { lat: ref.lat as number, lng: ref.lng as number } : null,
      idHint: ref.placeId ?? ref.cid ?? ref.ftid ?? '',
    });
    if (ref.placeId) p.placeId = ref.placeId;
    if (ref.cid) p.mapsUrl = mapsUrlFor({ cid: ref.cid, coords: p.coords, name: p.name });
    return p;
  }

  async nearby(q: NearbyQuery): Promise<PlaceDetails[]> {
    const cats = q.categories && q.categories.length > 0 ? [...new Set(q.categories)].sort() : [...CATEGORIES];
    const seed = fnv1a(`nearby|${q.lat.toFixed(4)}|${q.lng.toFixed(4)}|${Math.round(q.radiusM)}|${cats.join(',')}`);
    const r = rng(seed);
    const count = 25 + Math.floor(r() * 16);
    const used = new Map<string, number>();
    const all: { p: PlaceDetails; d: number }[] = [];
    const cosLat = Math.max(0.01, Math.cos((q.lat * Math.PI) / 180));
    for (let i = 0; i < count; i++) {
      // Weight everyday categories higher when nothing was requested.
      const category = cats[Math.floor(r() * cats.length)] as Category;
      const names = MOCK_NAMES[category];
      const baseName = names[Math.floor(r() * names.length)] as string;
      const n = (used.get(baseName) ?? 0) + 1;
      used.set(baseName, n);
      const name = n === 1 ? baseName : `${baseName} No. ${n}`;
      const bearing = r() * 2 * Math.PI;
      const dist = q.radiusM * Math.sqrt(r());
      const lat = Math.round((q.lat + (dist * Math.cos(bearing)) / M_PER_DEG) * 1e6) / 1e6;
      const lng = Math.round((q.lng + (dist * Math.sin(bearing)) / (M_PER_DEG * cosLat)) * 1e6) / 1e6;
      const p = buildMockPlace({ name, coords: { lat, lng }, category });
      all.push({ p, d: haversineM({ lat: q.lat, lng: q.lng }, { lat, lng }) });
    }
    return all
      .filter((x) => matchesFilters(x.p, q))
      .sort((a, b) => a.d - b.d || a.p.name.localeCompare(b.p.name))
      .slice(0, q.limit ?? 30)
      .map((x) => x.p);
  }

  async photo(ref: string, maxWidth: number): Promise<Response> {
    return new Response(mockPhotoSvg(ref, maxWidth), {
      headers: {
        'Content-Type': 'image/svg+xml; charset=utf-8',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    });
  }

  /** Inline `data:image/svg+xml` URL, usable directly as <img src>. */
  photoUrl(ref: string, maxWidth: number): string {
    return this.photoDataUrl(ref, maxWidth);
  }

  photoDataUrl(ref: string, maxWidth: number): string {
    return mockPhotoDataUrl(ref, maxWidth);
  }
}

/** Generated SVG for a mock photo ref. Throws ProviderError(404) for unknown refs. */
export function mockPhotoSvg(ref: string, maxWidth: number): string {
  const m = /^mock-([a-z]+)-([0-9a-f]{8})-(\d)$/.exec(ref);
  const cat = m?.[1] as Category | undefined;
  if (!m || !cat || !(CATEGORIES as readonly string[]).includes(cat)) {
    throw new ProviderError(404, 'not_found', 'Unknown photo reference');
  }
  const seed = parseInt(m[2] as string, 16) ^ (Number(m[3]) * 0x9e3779b1);
  const r = rng(seed >>> 0);
  const w = Math.max(64, Math.min(1600, Math.round(maxWidth)));
  const h = Math.round((w * 3) / 4);
  const h1 = Math.floor(r() * 360);
  const h2 = (h1 + 40 + Math.floor(r() * 80)) % 360;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 400 300">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${h1} 55% 78%)"/><stop offset="1" stop-color="hsl(${h2} 60% 62%)"/>` +
    `</linearGradient></defs><rect width="400" height="300" fill="url(#g)"/>` +
    `<text x="200" y="160" font-size="84" text-anchor="middle">${ICON[cat]}</text>` +
    `<text x="200" y="230" font-size="22" font-family="sans-serif" fill="#fff" fill-opacity="0.9" text-anchor="middle">${CATEGORY_LABEL[cat]} (sample)</text>` +
    `</svg>`
  );
}

export function mockPhotoDataUrl(ref: string, maxWidth: number): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(mockPhotoSvg(ref, maxWidth))}`;
}

const ICON: Record<Category, string> = {
  food: '🍽️',
  cafe: '☕',
  viewpoint: '🌄',
  nature: '🌳',
  water: '🌊',
  culture: '🏛️',
  shopping: '🛍️',
  activity: '🎟️',
  transport: '🚉',
  stay: '🛏️',
  other: '📍',
};
