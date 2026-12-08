import { haversineM, type Place } from '@detour/shared';
import { normalize } from './search';

export interface CityInfo {
  city: string;
  region?: string;
}

/**
 * Resolves a city (and optional region) for each place. Keyed by place id.
 * A network-backed implementation (reverse geocoding) can replace the local one without UI changes.
 */
export interface CityResolver {
  resolve(places: Place[]): Promise<Map<string, CityInfo>>;
}

const LEAD_PC = /^\p{Nd}{4,6}(?:\s+|$)/u;
const TRAIL_PC = /(?:^|\s)\p{Nd}{4,6}$/u;
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,}/i;
const COUNTRY_LOCALES = ['en', 'ar', 'tr', 'ms', 'fr', 'th', 'is', 'af'];

const countryNameCache = new Map<string, Set<string>>();
function countryNames(code: string | undefined): Set<string> {
  const key = code ?? '';
  const hit = countryNameCache.get(key);
  if (hit) return hit;
  const out = new Set<string>();
  if (code) {
    for (const loc of COUNTRY_LOCALES) {
      try {
        const n = new Intl.DisplayNames([loc], { type: 'region' }).of(code);
        if (n) out.add(normalize(n));
      } catch {
        /* locale unsupported */
      }
    }
    if (code === 'TR') out.add('turkiye').add('turkey');
  }
  countryNameCache.set(key, out);
  return out;
}

const clean = (s: string): string => s.replace(/\s+/g, ' ').trim();
const stripFederal = (s: string): string => clean(s.replace(/^Wilayah Persekutuan\s*/i, ''));

/** City/region from an address string, or undefined if it cannot be derived. */
export function cityFromAddress(address: string | undefined, countryCode?: string): CityInfo | undefined {
  if (!address) return undefined;
  const raw = address
    .split(/[,،]/)
    .map(clean)
    .filter(Boolean);
  if (raw.length < 2) return undefined;
  const names = countryNames(countryCode);
  let segs = raw;
  while (segs.length > 0 && names.has(normalize(segs[segs.length - 1] ?? ''))) segs = segs.slice(0, -1);
  const droppedCountry = segs.length < raw.length;
  segs = segs.filter((x) => !PLUS_CODE.test(x));

  // segments carrying a postcode next to a locality ("16340 Yıldırım/Bursa", "Sousse 4000")
  let pcIdx = -1;
  const stripped: string[] = [];
  let numeric = false;
  segs.forEach((seg) => {
    const t = seg.replace(LEAD_PC, '').replace(TRAIL_PC, '').trim();
    if (!t) {
      numeric = true;
      return;
    }
    if (t !== seg) pcIdx = stripped.length;
    stripped.push(t);
  });

  const localityOf = (seg: string): string => stripFederal(seg.split('/').map(clean).filter(Boolean).pop() ?? '');
  if (pcIdx >= 0) {
    const city = localityOf(stripped[pcIdx] ?? '');
    const next = stripped[pcIdx + 1];
    if (!city) return undefined;
    const region = next ? stripFederal(next) : undefined;
    return { city, ...(region && region !== city ? { region } : {}) };
  }
  if (stripped.length === 0) return undefined;
  if (stripped.length === 1 && (!droppedCountry || numeric)) return undefined; // a bare name or street
  const city = localityOf(stripped[stripped.length - 1] ?? '');
  return city && !/^\p{Nd}+$/u.test(city) ? { city } : undefined;
}

const CLUSTER_M = 10_000;
const ATTACH_M = 15_000;
const STOP = new Set(['street', 'road', 'the', 'and', 'jalan', 'sokak', 'cadde', 'mah']);

/** Most common address/name token shared by at least two members, else undefined. */
function commonToken(members: Place[]): string | undefined {
  const count = new Map<string, number>();
  for (const m of members) {
    const toks = new Set(
      `${m.address ?? ''} ${m.name}`
        .split(/[\s,،/.-]+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 3 && !/\d/.test(t) && !STOP.has(normalize(t))),
    );
    for (const t of toks) count.set(t, (count.get(t) ?? 0) + 1);
  }
  let best: [string, number] | undefined;
  for (const e of count) if (e[1] >= 2 && (!best || e[1] > best[1])) best = e;
  return best?.[0];
}

/** Local fallback: parse the address; places without a usable address join the nearest known city or form "Area N" clusters. */
export function resolveCitiesLocal(places: Place[]): Map<string, CityInfo> {
  const out = new Map<string, CityInfo>();
  const pending: Place[] = [];
  for (const p of places) {
    const info = cityFromAddress(p.address, p.countryCode);
    if (info) out.set(p.id, info);
    else if (p.coords) pending.push(p);
  }
  const known = places.filter((p) => p.coords && out.has(p.id));

  const byCountry = new Map<string, Place[]>();
  for (const p of pending) {
    const k = p.countryCode ?? '??';
    byCountry.set(k, [...(byCountry.get(k) ?? []), p]);
  }
  for (const group of byCountry.values()) {
    const clusters: Place[][] = [];
    for (const p of group) {
      const c = clusters.find((cl) => cl.some((q) => haversineM(p.coords!, q.coords!) <= CLUSTER_M));
      if (c) c.push(p);
      else clusters.push([p]);
    }
    let area = 0;
    for (const cl of clusters) {
      let nearest: { p: Place; d: number } | undefined;
      for (const m of cl) {
        for (const k of known) {
          if ((k.countryCode ?? '??') !== (m.countryCode ?? '??')) continue;
          const d = haversineM(m.coords!, k.coords!);
          if (d <= ATTACH_M && (!nearest || d < nearest.d)) nearest = { p: k, d };
        }
      }
      const attached = nearest ? out.get(nearest.p.id) : undefined;
      const label = attached?.city ?? commonToken(cl) ?? `Area ${++area}`;
      for (const m of cl) out.set(m.id, attached ? { ...attached } : { city: label });
    }
  }
  return out;
}

export const localCityResolver: CityResolver = {
  resolve: (places) => Promise.resolve(resolveCitiesLocal(places)),
};

/** Optimal-string-alignment (Damerau-Levenshtein with adjacent transpositions) distance. */
export function damerauLevenshtein(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const d: number[][] = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array<number>(y.length).fill(0)]);
  for (let j = 1; j <= y.length; j++) d[0]![j] = j;
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[x.length]![y.length]!;
}

/** Case, diacritics, punctuation and whitespace removed: the comparison form of a city label. */
const cityForm = (s: string): string => normalize(s).replace(/[^\p{L}\p{N}]+/gu, '');

const VARIANT_KM = 25;
const AREA_LABEL = /^Area \d+$/;

/**
 * Network-free clean-up of city labels: within one country, labels that differ only in case, diacritics,
 * punctuation or spacing, or by a typo-sized edit (distance 1, or 2 from 14 characters with the same first
 * and last letter; names of 8+ characters only), and whose pins lie within 25 km of each other, are one city. The most frequent
 * spelling wins (ties: the longer, then alphabetical). Returns the same array when nothing changes.
 */
export function unifyCityVariants(places: Place[]): Place[] {
  type Label = { label: string; form: string; n: number; pins: Array<{ lat: number; lng: number }> };
  const byCountry = new Map<string, Map<string, Label>>();
  for (const p of places) {
    if (!p.city || !p.coords || p.city === 'Elsewhere' || AREA_LABEL.test(p.city)) continue;
    const cc = p.countryCode ?? '??';
    const labels = byCountry.get(cc) ?? new Map<string, Label>();
    byCountry.set(cc, labels);
    const l = labels.get(p.city) ?? { label: p.city, form: cityForm(p.city), n: 0, pins: [] };
    l.n++;
    if (l.pins.length < 200) l.pins.push(p.coords);
    labels.set(p.city, l);
  }
  const rename = new Map<string, string>(); // `${cc}|${label}` -> canonical label
  for (const [cc, labels] of byCountry) {
    const list = [...labels.values()];
    if (list.length < 2) continue;
    const parent = list.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    const near = (a: Label, b: Label): boolean => a.pins.some((p) => b.pins.some((q) => haversineM(p, q) <= VARIANT_KM * 1000));
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        const short = Math.min(a.form.length, b.form.length);
        const dist = a.form === b.form ? 0 : short >= 8 ? damerauLevenshtein(a.form, b.form) : 9;
        // two edits only for long names that still start and end alike ("Northfield" / "Southfield" are two edits apart but differ)
        const sameEnds = a.form[0] === b.form[0] && a.form.at(-1) === b.form.at(-1);
        const similar = dist <= 1 || (dist === 2 && short >= 14 && sameEnds);
        if (similar && near(a, b)) parent[find(i)] = find(j);
      }
    }
    const groups = new Map<number, Label[]>();
    list.forEach((l, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), l]));
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const win = [...g].sort((a, b) => b.n - a.n || b.label.length - a.label.length || a.label.localeCompare(b.label))[0]!;
      for (const l of g) if (l !== win) rename.set(`${cc}|${l.label}`, win.label);
    }
  }
  if (rename.size === 0) return places;
  return places.map((p) => {
    const to = p.city ? rename.get(`${p.countryCode ?? '??'}|${p.city}`) : undefined;
    return to ? { ...p, city: to } : p;
  });
}

/** Writes resolved city/region onto places (never touches places the resolver skipped). */
export function applyCities(places: Place[], info: Map<string, CityInfo>): Place[] {
  return places.map((p) => {
    const c = info.get(p.id);
    return c ? { ...p, city: c.city, region: c.region } : p;
  });
}
