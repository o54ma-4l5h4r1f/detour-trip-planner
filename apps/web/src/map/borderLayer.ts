import L from 'leaflet';
import type { WorldFeature } from '../lib/geo';
import { regionName } from '../lib/regions';
import { cssVar } from './createMap';
import { isMapAlive } from './mapRegistry';

/**
 * Leaflet inserts string tooltip content as HTML. Labels here come from imported files,
 * shared links and public geocoders, so they are always passed as a text-only element.
 */
function textEl(text: string): HTMLElement {
  const el = document.createElement('span');
  el.textContent = text;
  el.dir = 'auto';
  return el;
}


export interface BorderState {
  /** Countries that have saved places (the only interactive ones). */
  withPlaces: string[];
  selected: Record<string, boolean>;
  hoverCC: string | null;
  world: WorldFeature[] | null;
  hires: Map<string, WorldFeature>;
  /** Trip steps: selected countries are thin and inert, the others are hidden. */
  planning?: boolean;
}

export class BorderLayer {
  private land: L.GeoJSON | null = null;
  private borders = L.layerGroup();
  private halo = L.layerGroup();
  private ring: L.Circle | null = null;

  constructor(
    private map: L.Map,
    private onToggle: (cc: string) => void,
  ) {
    map.createPane('land').style.zIndex = '150';
    this.borders.addTo(map);
    this.halo.addTo(map);
  }

  private dead = false;
  private get live(): boolean {
    return !this.dead && isMapAlive(this.map);
  }

  destroy(): void {
    this.dead = true;
    this.hideRing();
    this.land?.remove();
    this.borders.remove();
    this.halo.remove();
  }

  clear(): void {
    if (!this.live) return;
    this.land?.remove();
    this.land = null;
    this.borders.clearLayers();
    this.halo.clearLayers();
    this.ring = null;
  }

  /** Faint landmass behind everything (non-interactive). */
  drawLand(world: WorldFeature[] | null): void {
    if (!this.live) return;
    this.land?.remove();
    this.land = null;
    if (!world) return;
    const mute = cssVar('--mute');
    this.land = L.geoJSON(world as unknown as GeoJSON.Feature[], {
      pane: 'land',
      interactive: false,
      style: { fillColor: mute, fillOpacity: 0.16, color: mute, weight: 0.6, opacity: 0.5 },
    }).addTo(this.map);
  }

  drawBorders(st: BorderState): void {
    if (!this.live) return;
    this.borders.clearLayers();
    const acc = cssVar('--accent');
    const ink = cssVar('--ink');
    const byCode = new Map((st.world ?? []).map((f) => [f.properties.code, f]));
    for (const cc of st.withPlaces) {
      const f = st.hires.get(cc) ?? byCode.get(cc);
      if (!f) continue;
      const on = !!st.selected[cc];
      const pl = !!st.planning;
      if (pl && !on) continue;
      const hov = st.hoverCC === cc;
      L.geoJSON(f as unknown as GeoJSON.Feature, {
        style: {
          color: on ? acc : ink,
          weight: hov ? 3.5 : on ? (pl ? 1.2 : 2) : 1,
          opacity: on ? (pl ? 0.55 : 0.95) : 0.3,
          dashArray: on ? undefined : '3 5',
          fillColor: acc,
          fillOpacity: on ? (pl ? 0.02 : hov ? 0.12 : 0.06) : 0,
        },
        interactive: !pl,
      })
        .on('click', () => this.onToggle(cc))
        .bindTooltip(textEl(regionName(cc)), { sticky: true, className: 'halo' })
        .addTo(this.borders);
    }
  }

  /** Labelled ring around a set of points (city hover). */
  showRing(points: Array<{ lat: number; lng: number }>, label: string): void {
    this.hideRing();
    if (!this.live) return;
    if (!points.length) return;
    const c = {
      lat: points.reduce((a, p) => a + p.lat, 0) / points.length,
      lng: points.reduce((a, p) => a + p.lng, 0) / points.length,
    };
    const ll = L.latLng(c.lat, c.lng);
    const r = Math.max(2500, 1.25 * Math.max(...points.map((p) => ll.distanceTo([p.lat, p.lng]))));
    const acc = cssVar('--accent');
    this.ring = L.circle(ll, { radius: r, color: acc, weight: 2, dashArray: '4 6', fillColor: acc, fillOpacity: 0.12, interactive: false })
      .addTo(this.halo)
      .bindTooltip(textEl(label), { permanent: true, direction: 'top', className: 'halo' });
    this.ring.openTooltip();
  }

  hideRing(): void {
    if (this.ring) this.halo.removeLayer(this.ring);
    this.ring = null;
  }
}
