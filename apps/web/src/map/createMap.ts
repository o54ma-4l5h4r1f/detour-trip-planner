import L from 'leaflet';
import { isMapAlive } from './mapRegistry';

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

const NOTE_TEXT = 'Map background unavailable — plan still works';

/**
 * Adds tile source `index`; after repeated failures it removes only its own layer (and listeners)
 * and moves on. Re-entrancy safe: a source gives up at most once. When every source failed the
 * map stays usable on the blank `--paper` background and shows a small note.
 */
function addTiles(map: L.Map, index: number): void {
  const src = TILE_SOURCES[index];
  if (!src) {
    showNote(map);
    return;
  }
  const layer = L.tileLayer(src.url, {
    attribution: src.attribution,
    maxZoom: src.maxZoom,
    subdomains: src.subdomains ?? 'abc',
    referrerPolicy: 'strict-origin-when-cross-origin',
  });
  let errors = 0;
  let loaded = 0;
  let gaveUp = false;
  const onLoad = (): void => {
    loaded += 1;
    hideNote(map);
  };
  const onError = (): void => {
    if (gaveUp) return;
    errors += 1;
    // Only give up on a source that is mostly failing, not on a single missing tile.
    if (errors < ERROR_LIMIT || errors <= loaded) return;
    gaveUp = true;
    layer.off('tileload', onLoad);
    layer.off('tileerror', onError);
    // not inside Leaflet's own tile callback
    setTimeout(() => {
      if (map.hasLayer(layer)) map.removeLayer(layer);
      if (isMapAlive(map)) addTiles(map, index + 1);
    }, 0);
  };
  layer.on('tileload', onLoad);
  layer.on('tileerror', onError);
  layer.addTo(map);
}

const noteOf = (map: L.Map): HTMLElement | null => map.getContainer().querySelector('.tile-note');
function showNote(map: L.Map): void {
  if (noteOf(map)) return;
  const el = document.createElement('div');
  el.className = 'tile-note mute';
  el.setAttribute('role', 'status');
  el.textContent = NOTE_TEXT;
  map.getContainer().appendChild(el);
}
function hideNote(map: L.Map): void {
  noteOf(map)?.remove();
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
  const c = map.getContainer();
  c.setAttribute('role', 'region');
  c.setAttribute(
    'aria-label',
    'Map of your saved places. Pins are not individual tab stops: choose places from the list in the panel. Arrow keys pan the map, plus and minus zoom.',
  );
  return map;
}

export const cssVar = (name: string): string => getComputedStyle(document.body).getPropertyValue(name).trim();
