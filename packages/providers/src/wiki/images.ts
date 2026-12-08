/** Wikimedia image URLs -> loadable photo refs with an attribution page, without any extra request. */
import { commonsFileUrl, commonsPageUrl } from '../osm/photos';

export interface WikiPhoto {
  /** Directly loadable `Special:FilePath` URL (or the original thumbnail for files local to a wiki). */
  url: string;
  /** Attribution page: the Commons file page, or the wiki's own file page. */
  credit: string;
}

/** `File:Name.jpg` named by a Commons URL (Special:FilePath, /wiki/File:, upload.wikimedia.org original or thumb). */
export function commonsFileFromUrl(url: string): string | null {
  const a = /commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^?#]+)/i.exec(url);
  if (a?.[1]) return `File:${safeDecode(a[1])}`;
  const b = /commons\.wikimedia\.org\/wiki\/(File:[^?#]+)/i.exec(url);
  if (b?.[1]) return safeDecode(b[1]);
  const c = /(?:upload|thumb)\.wikimedia\.org\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i.exec(url);
  if (c?.[1]) return `File:${safeDecode(c[1])}`;
  return null;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Photo for a Wikidata P18 value (a `Special:FilePath` URL or a bare file name). */
export function photoFromP18(value: string, width: number): WikiPhoto | null {
  const file = commonsFileFromUrl(value) ?? (/\.(jpe?g|png|webp|gif|tiff?)$/i.test(value) ? `File:${value.replace(/^file:/i, '')}` : null);
  if (!file || !/\.(jpe?g|png|webp)$/i.test(file)) return null;
  return { url: commonsFileUrl(file, width), credit: commonsPageUrl(file) };
}

/**
 * Photo for a Wikipedia `pageimages` thumbnail URL. Thumbnails of Commons files are re-pointed at
 * `Special:FilePath` (any width allowed there); files that live on the wiki itself keep their thumbnail URL.
 */
export function photoFromThumbnail(src: string, lang: string, width: number): WikiPhoto | null {
  const file = commonsFileFromUrl(src);
  if (file) {
    if (!/\.(jpe?g|png|webp)$/i.test(file)) return null;
    return { url: commonsFileUrl(file, width), credit: commonsPageUrl(file) };
  }
  const m = /(?:upload|thumb)\.wikimedia\.org\/wikipedia\/[a-z-]+\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/?#]+)/i.exec(src);
  if (!m?.[1] || !/^https:\/\//.test(src)) return null;
  return { url: src, credit: `https://${lang}.wikipedia.org/wiki/File:${m[1]}` };
}
