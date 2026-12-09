/**
 * Openverse (CC-licensed images, https://api.openverse.org/v1/images/), text search "<name> <city>".
 * Anonymous limits (response headers x-ratelimit-limit-anon_burst / _sustained, verified Dec 2026): 100 requests per
 * minute burst and 1000 per day. Detour spends at most ONE request per place and a per-session cap far below that, and
 * stops on 401 / 429. Results carry no coordinates, so a hit is accepted only when its title / tags name the place
 * strongly AND the city (or country) is also named there: a wrong photo is worse than none.
 */
import type { PhotoMeta } from '@detour/shared';
import { foldText, significantTokens } from '../osm/match';
import { nameMatch } from './commons';

export const OPENVERSE_API = 'https://api.openverse.org/v1/images/';

export function openverseUrl(name: string, city: string | undefined): string {
  const q = new URLSearchParams({ q: `${name.split(',')[0]!.trim()} ${city ?? ''}`.trim(), page_size: '5', category: 'photograph', mature: 'false' });
  return `${OPENVERSE_API}?${q.toString()}`;
}

/** A name with >= 2 identity-carrying tokens: "Mall of Somewhere" yes, "Starbucks" or "Central Park" no. */
export const isDistinctive = (name: string): boolean => significantTokens(name.split(',')[0] ?? name).length >= 2;

export interface OpenverseHit {
  title: string;
  thumbnail: string;
  creator?: string | undefined;
  license?: string | undefined;
  landing?: string | undefined;
  tags: string[];
  width?: number | undefined;
  height?: number | undefined;
}

type Json = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function parseOpenverse(body: unknown): OpenverseHit[] {
  const results = (body as Json | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: OpenverseHit[] = [];
  for (const r of results as Json[]) {
    const thumb = str(r?.thumbnail) || str(r?.url);
    if (!/^https:\/\//.test(thumb) || r.mature === true) continue;
    const lic = str(r.license).toUpperCase();
    const ver = str(r.license_version);
    const tags = (Array.isArray(r.tags) ? (r.tags as Json[]) : []).map((t) => str(t?.name)).filter(Boolean);
    const w = Number(r.width);
    const h = Number(r.height);
    out.push({
      title: str(r.title).slice(0, 200),
      thumbnail: thumb,
      ...(str(r.creator) ? { creator: str(r.creator).slice(0, 120) } : {}),
      ...(lic ? { license: lic === 'CC0' || lic === 'PDM' ? lic : `CC ${lic}${ver ? ` ${ver}` : ''}` } : {}),
      ...(/^https?:\/\//.test(str(r.foreign_landing_url)) ? { landing: str(r.foreign_landing_url) } : {}),
      tags,
      ...(Number.isFinite(w) ? { width: w } : {}),
      ...(Number.isFinite(h) ? { height: h } : {}),
    });
  }
  return out;
}

/** The first hit that is confidently this place, else null. */
export function acceptOpenverse(
  hits: readonly OpenverseHit[],
  want: { name: string; aliases?: readonly string[] | undefined; city?: string | undefined; country?: string | undefined },
): PhotoMeta | null {
  const where = [want.city, want.country].filter((x): x is string => !!x).map((x) => foldText(x)).filter((x) => x.length >= 3);
  for (const h of hits) {
    if (h.width !== undefined && h.width < 400) continue;
    const text = `${h.title} | ${h.tags.join(' | ')}`;
    if (nameMatch(want.name.split(',')[0]!, want.aliases ?? [], h.title) < 0.99 && nameMatch(want.name.split(',')[0]!, want.aliases ?? [], text) < 0.99) continue;
    const folded = ` ${foldText(text)} `;
    const placed = where.some((w) => folded.includes(` ${w} `));
    // no city / country known: only a very specific name (>= 3 identity tokens) is accepted on its own
    if (where.length > 0 ? !placed : significantTokens(want.name).length < 3) continue;
    return {
      url: h.thumbnail,
      kind: 'photo',
      source: 'openverse',
      ...(h.creator ? { credit: h.creator } : {}),
      ...(h.license ? { license: h.license } : {}),
      ...(h.landing ? { creditUrl: h.landing } : {}),
    };
  }
  return null;
}
