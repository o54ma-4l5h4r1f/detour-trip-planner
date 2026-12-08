import L from 'leaflet';

interface TileSource {
  url: string;
  attribution: string;
  subdomains?: string;
  maxZoom: number;
}

/**
 * Public, keyless raster tile servers, tried in order. The light/dark look is a CSS
 * filter (`--tiles`), so one source serves both themes. If a source starts failing
 * (blocked referrer, outage) the map switches to the next one. CARTO basemaps are not
 * used: they answer HTTP 200 with an "API key required" watermark tile.
 */
export const TILE_SOURCES: TileSource[] = [
  {
    url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
  },
  {
    url: 'https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors, tiles: Humanitarian OpenStreetMap Team, hosted by OSM France',
    subdomains: 'abc',
    maxZoom: 19,
  },
  {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles © Esri',
    maxZoom: 19,
  },
  {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
  },
];

/** Tile errors tolerated before moving to the next source. */
const ERROR_LIMIT = 4;

function addTiles(map: L.Map, index: number): void {
  const src = TILE_SOURCES[index];
  if (!src) return;
  const layer = L.tileLayer(src.url, {
    attribution: src.attribution,
    maxZoom: src.maxZoom,
    subdomains: src.subdomains ?? 'abc',
    referrerPolicy: 'strict-origin-when-cross-origin',
  });
  let errors = 0;
  let loaded = 0;
  layer.on('tileload', () => {
    loaded += 1;
  });
  layer.on('tileerror', () => {
    errors += 1;
    // Only give up on a source that is mostly failing, not on a single missing tile.
    if (errors >= ERROR_LIMIT && errors > loaded && index + 1 < TILE_SOURCES.length) {
      layer.off();
      map.removeLayer(layer);
      addTiles(map, index + 1);
    }
  });
  layer.addTo(map);
}

export function createMap(el: HTMLElement): L.Map {
  const map = L.map(el, { zoomControl: false, worldCopyJump: true, minZoom: 2 }).setView([28, 45], 3);
  L.control
    .zoom({
      position: 'bottomright',
      zoomInTitle: 'Zoom in',
      zoomOutTitle: 'Zoom out',
    })
    .addTo(map);
  addTiles(map, 0);
  map.attributionControl.setPrefix(false);
  map.getContainer().setAttribute('aria-label', 'Map of your saved places');
  return map;
}

export const cssVar = (name: string): string => getComputedStyle(document.body).getPropertyValue(name).trim();
