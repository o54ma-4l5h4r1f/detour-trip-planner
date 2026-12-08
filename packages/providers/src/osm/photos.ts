/**
 * Photos from Wikimedia (all keyless and CORS-enabled for the API calls; the images themselves are plain
 * <img> loads from commons.wikimedia.org Special:FilePath, which redirects to upload.wikimedia.org).
 * Order: OSM `image`/`wikimedia_commons` tag -> Wikidata P18 -> Wikipedia page image -> Commons category (P373).
 */
import { DAY, type KeyValueCache } from '../core';
import type { Tags } from './tags';

const COMMONS = 'https://commons.wikimedia.org';
export const MAX_PHOTOS = 5;

export interface PhotoSource {
  wikidata?: string | undefined;
  wikipedia?: string | undefined;
  /** "File:X.jpg" or "Category:X" */
  commons?: string | undefined;
}
export interface PhotoResult {
  photos: string[];
  photoCredits: string[];
}

const FILE_EXT = /\.(jpe?g|png|webp)$/i;

export const fileTitle = (name: string): string => name.replace(/^(?:file|image):/i, '').replace(/_/g, ' ').trim();

/** Directly loadable image URL (302 -> upload.wikimedia.org). */
export const commonsFileUrl = (file: string, width: number): string =>
  `${COMMONS}/wiki/Special:FilePath/${encodeURIComponent(fileTitle(file).replace(/ /g, '_'))}?width=${Math.round(width)}`;

export const commonsPageUrl = (file: string): string =>
  `${COMMONS}/wiki/File:${encodeURIComponent(fileTitle(file).replace(/ /g, '_'))}`;

/** Re-size a `photos[]` entry produced here (or a Wikimedia thumb URL). Other URLs pass through. */
export function resizePhotoUrl(url: string, width: number): string {
  const w = Math.round(width);
  if (url.startsWith(`${COMMONS}/wiki/Special:FilePath/`)) return url.replace(/([?&])width=\d+/, `$1width=${w}`);
  return url.replace(/\/\d+px-([^/]+)$/, `/${w}px-$1`);
}

/** Commons file named by OSM tags (`wikimedia_commons`, or `image` pointing at Commons), if any. */
export function commonsFromTags(t: Tags): string | undefined {
  const wc = t.wikimedia_commons?.trim();
  if (wc && /^(file|category):/i.test(wc)) return wc;
  const img = t.image?.trim();
  if (img) {
    if (/^file:/i.test(img)) return img;
    const m = /commons\.wikimedia\.org\/wiki\/(File:[^?#]+)/i.exec(img);
    if (m?.[1]) return decodeURIComponent(m[1]);
    const u = /upload\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i.exec(img);
    if (u?.[1]) return `File:${decodeURIComponent(u[1])}`;
  }
  return wc || undefined;
}

type Json = Record<string, unknown>;
/** Throws on network errors / non-404 failures (so partial results are not cached). */
async function getJson(f: typeof fetch, url: string): Promise<Json | null> {
  const res = await f(url, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Json;
}

const wikidataClaims = async (f: typeof fetch, qid: string, prop: string): Promise<string[]> => {
  const j = await getJson(
    f,
    `https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=${encodeURIComponent(qid)}&property=${prop}&format=json&origin=*`,
  );
  const claims = (j?.claims as Record<string, { mainsnak?: { datavalue?: { value?: unknown } } }[]> | undefined)?.[prop] ?? [];
  return claims.flatMap((c) => (typeof c.mainsnak?.datavalue?.value === 'string' ? [c.mainsnak.datavalue.value] : []));
};

async function wikipediaImageFile(f: typeof fetch, wikipedia: string): Promise<string | null> {
  const m = /^([a-z-]{2,12}):(.+)$/i.exec(wikipedia);
  if (!m) return null;
  const j = await getJson(
    f,
    `https://${m[1]}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent((m[2] ?? '').replace(/ /g, '_'))}?redirect=true`,
  );
  const src = (j?.originalimage as { source?: string } | undefined)?.source ?? (j?.thumbnail as { source?: string } | undefined)?.source;
  if (!src) return null;
  const c = /\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/.exec(src);
  return c?.[1] ? `File:${decodeURIComponent(c[1])}` : null;
}

async function categoryFiles(f: typeof fetch, category: string, limit: number): Promise<string[]> {
  const title = /^category:/i.test(category) ? category : `Category:${category}`;
  const j = await getJson(
    f,
    `${COMMONS}/w/api.php?action=query&list=categorymembers&cmtitle=${encodeURIComponent(title)}&cmtype=file&cmlimit=${limit * 3}&format=json&origin=*`,
  );
  const members = ((j?.query as { categorymembers?: { title?: string }[] } | undefined)?.categorymembers ?? []).flatMap((m) =>
    m.title && FILE_EXT.test(m.title) ? [m.title] : [],
  );
  return members.slice(0, limit);
}

/** Resolve up to MAX_PHOTOS Commons photos for a place; never throws; cached 30 days when complete. */
export async function resolvePhotos(
  f: typeof fetch,
  cache: KeyValueCache,
  src: PhotoSource,
  width = 800,
): Promise<PhotoResult> {
  const key = `osm:photos:${src.commons ?? ''}|${src.wikidata ?? ''}|${src.wikipedia ?? ''}|${width}`;
  if (!src.commons && !src.wikidata && !src.wikipedia) return { photos: [], photoCredits: [] };
  let complete = true;
  const run = async (): Promise<PhotoResult> => {
    const files: string[] = [];
    const add = (name: string | null | undefined): void => {
      if (!name || !FILE_EXT.test(name)) return;
      const t = fileTitle(name).toLowerCase();
      if (!files.some((x) => fileTitle(x).toLowerCase() === t) && files.length < MAX_PHOTOS) files.push(name);
    };
    let category: string | undefined;
    if (src.commons) {
      if (/^category:/i.test(src.commons)) category = src.commons;
      else add(src.commons);
    }
    const guard = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
      try {
        return await p;
      } catch {
        complete = false;
        return fallback;
      }
    };
    if (src.wikidata && files.length === 0) {
      for (const v of (await guard(wikidataClaims(f, src.wikidata, 'P18'), [])).slice(0, 3)) add(v);
    }
    if (files.length === 0 && src.wikipedia) add(await guard(wikipediaImageFile(f, src.wikipedia), null));
    if (!category && src.wikidata && files.length > 0) {
      const p373 = (await guard(wikidataClaims(f, src.wikidata, 'P373'), []))[0];
      if (p373) category = p373;
    }
    if (category && files.length < MAX_PHOTOS) {
      for (const m of await guard(categoryFiles(f, category, MAX_PHOTOS), [])) add(m);
    }
    return { photos: files.map((x) => commonsFileUrl(x, width)), photoCredits: files.map(commonsPageUrl) };
  };
  const hit = await cache.get(key);
  if (hit) {
    try {
      return JSON.parse(hit) as PhotoResult;
    } catch {
      /* refetch */
    }
  }
  const res = await run();
  if (complete) await cache.put(key, JSON.stringify(res), 30 * DAY);
  return res;
}
