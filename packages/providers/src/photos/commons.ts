/**
 * Wikimedia Commons GeoSearch: photos geotagged near a coordinate, no article needed. One request serves every place
 * of a ~300 m cell (the files carry their own coordinates; each place filters them locally).
 * Ranking: (i) files whose title / description / categories name the place, within NAMED_RADIUS_M -> real photos;
 * (ii) otherwise the best photos within a category-dependent radius -> "nearby" (NOT a photo of the place).
 */
import { haversineM, type Category, type LatLng, type PhotoMeta } from '@detour/shared';
import { foldText, nameVariants, significantTokens } from '../osm/match';
import { commonsFileUrl } from '../osm/photos';

export const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
export const NAMED_RADIUS_M = 400;
export const MIN_WIDTH = 640;

/** Radius within which an unnamed photo still counts as "taken near this place". */
export function nearbyRadiusM(c: Category | undefined): number {
  switch (c) {
    case 'viewpoint':
    case 'nature':
    case 'water':
      return 300;
    case 'culture':
      return 150;
    case 'transport':
    case 'activity':
      return 120;
    default:
      return 80; // food, cafe, shopping, stay, other
  }
}

export interface CommonsImage {
  /** "File:X.jpg" */
  title: string;
  lat: number;
  lng: number;
  width: number;
  height: number;
  mime: string;
  /** Plain text: file name, description and categories, for name matching and junk detection. */
  text: string;
  /** Plain-text file name without prefix and extension. */
  label: string;
  author?: string | undefined;
  license?: string | undefined;
  pageUrl: string;
}

export function geoSearchUrl(c: LatLng, radiusM: number, limit = 100): string {
  const q = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    generator: 'geosearch',
    ggsnamespace: '6',
    ggscoord: `${c.lat.toFixed(6)}|${c.lng.toFixed(6)}`,
    ggsradius: String(Math.max(10, Math.min(10_000, Math.round(radiusM)))),
    ggslimit: String(limit),
    prop: 'imageinfo|categories|coordinates',
    clshow: '!hidden',
    cllimit: 'max',
    coprimary: 'all',
    iiprop: 'url|extmetadata|size|mime',
    iiextmetadatafilter: 'Artist|LicenseShortName|ImageDescription|ObjectName',
  });
  return `${COMMONS_API}?${q.toString()}`;
}

const stripHtml = (s: string): string =>
  s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(?:amp|quot|#39|lt|gt|nbsp);/g, (m) => ({ '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' })[m] ?? m)
    .replace(/\s+/g, ' ')
    .trim();

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Parse a GeoSearch response (generator pages with imageinfo + categories + coordinates). Malformed pages are skipped. */
export function parseGeoSearch(body: unknown): CommonsImage[] {
  const pages = obj(obj(obj(body)?.query)?.pages);
  if (!pages) return [];
  const out: CommonsImage[] = [];
  for (const raw of Object.values(pages)) {
    const pg = obj(raw);
    const title = str(pg?.title);
    const info = obj(Array.isArray(pg?.imageinfo) ? pg.imageinfo[0] : null);
    const co = obj(Array.isArray(pg?.coordinates) ? pg.coordinates[0] : null);
    if (!pg || !title.startsWith('File:') || !info || !co) continue;
    const lat = Number(co.lat);
    const lng = Number(co.lon);
    const width = Number(info.width);
    const height = Number(info.height);
    if (![lat, lng, width, height].every(Number.isFinite)) continue;
    const meta = obj(info.extmetadata) ?? {};
    const val = (k: string): string => stripHtml(str(obj(meta[k])?.value));
    const cats = (Array.isArray(pg.categories) ? pg.categories : []).map((c) => str(obj(c)?.title).replace(/^Category:/, ''));
    const label = title.replace(/^File:/, '').replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/_/g, ' ');
    const author = val('Artist');
    const license = val('LicenseShortName');
    out.push({
      title,
      lat,
      lng,
      width,
      height,
      mime: str(info.mime),
      label,
      text: [label, val('ObjectName'), val('ImageDescription'), ...cats].join(' | '),
      ...(author ? { author: author.slice(0, 120) } : {}),
      ...(license ? { license: license.slice(0, 40) } : {}),
      pageUrl: str(info.descriptionurl) || `https://commons.wikimedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
    });
  }
  return out;
}

/** Maps, plans, logos, scans, documents, diagrams, flags, coats of arms ... never a picture of a place. */
const JUNK =
  /\b(maps?|mapa|karte|plans?|plan view|floor ?plans?|logo|logos|coat of arms|wappen|blason|flag|diagram|diagrams|chart|schematic|document|documents|manuscript|manuscripts|newspaper|poster|pdf|svg|scan|scans|scanned|stamp|banknote|coin|postcard|engraving|lithograph|drawing|sketch|panorama strip|icon|signature|certificate|brochure|timetable|screenshot|route map|locator|location map|seal|emblem|plaque)\b/i;

export const isJunk = (i: CommonsImage): boolean => JUNK.test(i.text);

/** Real, decent photographs only. */
export function isUsable(i: CommonsImage): boolean {
  if (!/^image\/(jpeg|png|webp)$/.test(i.mime)) return false;
  if (i.width < MIN_WIDTH || i.height < 300) return false;
  const ar = i.width / i.height;
  if (ar > 2.4 || ar < 0.6) return false; // panorama strips, tall scans
  return !isJunk(i);
}

/** Title with camera numbering stripped: "IMG_0123", "(37343071951)", "2019-05-03" -> near-identical titles collapse. */
export const dedupeKey = (label: string): string => foldText(label).replace(/\b\d+\b/g, '').replace(/\s+/g, ' ').trim();

const tokenHit = (tok: string, hay: Set<string>): boolean => {
  if (hay.has(tok)) return true;
  if (tok.length < 5) return false;
  for (const h of hay) if (h.length >= 5 && (h.startsWith(tok) || tok.startsWith(h))) return true;
  return false;
};

/**
 * 0..1: how strongly the file text names the place. Needs >= 2 significant tokens matched (or the single token when the
 * name has only one of >= 5 letters); labels in other languages go in `aliases`.
 */
export function nameMatch(name: string, aliases: readonly string[], text: string): number {
  const hay = new Set(foldText(text).split(' ').filter(Boolean));
  let best = 0;
  for (const n of [...nameVariants(name), ...aliases]) {
    const toks = significantTokens(n);
    if (toks.length === 0) continue;
    const hits = toks.filter((t) => tokenHit(t, hay)).length;
    if (toks.length === 1 ? hits === 1 && toks[0]!.length >= 5 : hits >= 2 && hits / toks.length >= 0.6) best = Math.max(best, hits / toks.length);
  }
  return best;
}

export interface PlaceWanted {
  name: string;
  coords: LatLng;
  category?: Category | undefined;
  aliases?: readonly string[] | undefined;
}

const quality = (i: CommonsImage): number => (i.width >= i.height ? 1 : 0.4) + Math.min(1, i.width / 3000) * 0.5;

export interface Picked {
  named: CommonsImage[];
  nearby: CommonsImage[];
}

/** Split the files around a place into name-matched ones and merely-near ones (both usable, deduped, best first, <= max). */
export function pickCommons(images: readonly CommonsImage[], want: PlaceWanted, max = 3): Picked {
  const usable = images.filter(isUsable);
  const radius = nearbyRadiusM(want.category);
  const named: Array<{ i: CommonsImage; s: number }> = [];
  const near: Array<{ i: CommonsImage; s: number }> = [];
  for (const i of usable) {
    const d = haversineM(want.coords, { lat: i.lat, lng: i.lng });
    if (d <= NAMED_RADIUS_M) {
      const m = nameMatch(want.name, want.aliases ?? [], i.text);
      if (m > 0) {
        named.push({ i, s: m * 2 + quality(i) - d / 1000 });
        continue;
      }
    }
    if (d <= radius) near.push({ i, s: quality(i) - (d / radius) * 1.2 });
  }
  const top = (xs: Array<{ i: CommonsImage; s: number }>): CommonsImage[] => {
    const seen = new Set<string>();
    const out: CommonsImage[] = [];
    for (const { i } of xs.sort((a, b) => b.s - a.s)) {
      const k = dedupeKey(i.label) || i.title;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(i);
      if (out.length >= max) break;
    }
    return out;
  };
  return { named: top(named), nearby: top(near) };
}

export function commonsMeta(i: CommonsImage, kind: 'photo' | 'nearby', width: number): PhotoMeta {
  return {
    url: commonsFileUrl(i.title, width),
    kind,
    source: 'commons',
    ...(i.author ? { credit: i.author } : {}),
    ...(i.license ? { license: i.license } : {}),
    creditUrl: i.pageUrl,
  };
}
