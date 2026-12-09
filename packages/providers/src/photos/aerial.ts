/**
 * Last resort: an aerial view of the exact spot from Esri World Imagery tiles (keyless, CORS-open, plain <img> loads).
 * One 256 px tile, not a mosaic: the 2x2 mosaic needs four <img> and a clipping box in every component that shows
 * photos (thumbnail, card, sheet, row), a single tile scaled to a 16:10 card is still readable (checked on real tiles of
 * a city centre, a waterfall and a desert site), and `focus` tells the UI where the spot lies in the tile.
 * Where Esri has no imagery at a zoom it serves a grey "Map data not yet available" tile of 2521 bytes (verified):
 * a HEAD request on the tile (Content-Length, CORS-readable) detects it and the next lower zoom is used.
 * Attribution: "Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community".
 */
import type { LatLng, PhotoMeta } from '@detour/shared';

export const ESRI_TILES = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile';
export const ESRI_CREDIT = 'Esri, Maxar, Earthstar Geographics, and the GIS User Community';
export const ESRI_LICENSE = 'Source: Esri World Imagery';
export const ESRI_CREDIT_URL = 'https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9';
/** Zoom levels tried, best first. */
export const AERIAL_ZOOMS = [18, 17, 16, 15] as const;
/** The grey placeholder tile is ~2.5 KB; real imagery tiles are far bigger. */
export const PLACEHOLDER_MAX_BYTES = 3000;

export interface TileRef {
  z: number;
  x: number;
  y: number;
  /** Percent from the left / top of the tile where the spot lies. */
  fx: number;
  fy: number;
}

export function tileOf(c: LatLng, z: number): TileRef {
  const lat = Math.max(-85.0511, Math.min(85.0511, c.lat));
  const n = 2 ** z;
  const xf = ((c.lng + 180) / 360) * n;
  const yf = ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const x = Math.min(n - 1, Math.max(0, Math.floor(xf)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(yf)));
  return { z, x, y, fx: Math.round((xf - x) * 1000) / 10, fy: Math.round((yf - y) * 1000) / 10 };
}

export const tileUrl = (t: Pick<TileRef, 'z' | 'x' | 'y'>): string => `${ESRI_TILES}/${t.z}/${t.y}/${t.x}`;

export function aerialMeta(t: TileRef): PhotoMeta {
  return {
    url: tileUrl(t),
    kind: 'aerial',
    source: 'esri',
    credit: ESRI_CREDIT,
    license: ESRI_LICENSE,
    creditUrl: ESRI_CREDIT_URL,
    focus: { x: t.fx, y: t.fy },
  };
}

/**
 * The best tile that has imagery. A failed HEAD (offline, blocked) is not proof of a placeholder: the zoom is then used
 * as is (z17 when nothing could be checked, which has imagery nearly everywhere on land).
 */
export async function aerialFor(c: LatLng, f: typeof fetch, signal?: AbortSignal): Promise<PhotoMeta> {
  for (const z of AERIAL_ZOOMS) {
    const t = tileOf(c, z);
    if (z === AERIAL_ZOOMS[AERIAL_ZOOMS.length - 1]) return aerialMeta(t);
    try {
      const r = await f(tileUrl(t), { method: 'HEAD', ...(signal ? { signal } : {}) });
      if (!r.ok) continue;
      const len = Number(r.headers.get('content-length'));
      if (Number.isFinite(len) && len > 0 && len <= PLACEHOLDER_MAX_BYTES) continue;
      return aerialMeta(t);
    } catch (e) {
      if (signal?.aborted) throw e;
      return aerialMeta(tileOf(c, 17));
    }
  }
  return aerialMeta(tileOf(c, 15));
}
