/**
 * THE one gate for every URL that data can feed into `href`, `src` or `window.open`: place.mapsUrl, website,
 * Wikipedia links, photo URLs and credits. Only plain http(s) URLs survive (parsed with `new URL`, so `javascript:`,
 * `data:`, `blob:`, `file:` and malformed values are dropped). Call it at RENDER time, not only at import time:
 * data also arrives from public APIs and from sessionStorage.
 */
export function safeHttpUrl(u: unknown): string | undefined {
  if (typeof u !== 'string' || u.length > 2000) return undefined;
  try {
    const url = new URL(u);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}
