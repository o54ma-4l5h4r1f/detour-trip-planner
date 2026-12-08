import L from 'leaflet';

/** Same tile source as the design prototype; light/dark look is a CSS filter (`--tiles`). */
export const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

export function createMap(el: HTMLElement): L.Map {
  const map = L.map(el, { zoomControl: false, worldCopyJump: true, minZoom: 2 }).setView([28, 45], 3);
  L.control
    .zoom({
      position: 'bottomright',
      zoomInTitle: 'Zoom in',
      zoomOutTitle: 'Zoom out',
    })
    .addTo(map);
  L.tileLayer(TILE_URL, {
    attribution: '© OpenStreetMap contributors',
    maxZoom: 19,
    referrerPolicy: 'strict-origin-when-cross-origin',
  }).addTo(map);
  map.attributionControl.setPrefix(false);
  map.getContainer().setAttribute('aria-label', 'Map of your saved places');
  return map;
}

export const cssVar = (name: string): string => getComputedStyle(document.body).getPropertyValue(name).trim();
