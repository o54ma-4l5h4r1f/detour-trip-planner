import L from 'leaflet';
import { isMapAlive } from './mapRegistry';
import type { LatLng, Place } from '@detour/shared';
import { iconSvg } from '../lib/icons';
import { markup } from './dom';
import { bandDots, type Row } from '../screens/discover/model';
import { cssVar } from './createMap';

export interface DiscoverDraw {
  stay: LatLng;
  radiusKm: number;
  /** Saved places in the trip scope (accent dots, stars for must-sees). */
  saved: readonly Place[];
  /** Candidates not saved yet, best first. */
  rows: readonly Row[];
  /** The provider has star ratings (else a notability marker). */
  ratings: boolean;
  selId: string | null;
  hotId: string | null;
}

export interface DiscoverHandlers {
  onSelect(id: string): void;
}

/** At most this many candidate pills at once: the best ones in view, more as you zoom, pan or filter. */
export const MAX_PILLS = 120;

const icon = (html: string | HTMLElement, size: number): L.DivIcon =>
  L.divIcon({ className: '', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });

/** Distance ring around the stay, saved places as dots, candidates as rating / notability pills, the stay as "H". */
export class DiscoverLayer {
  private ring = L.layerGroup();
  private pins = L.layerGroup();
  private d: DiscoverDraw | null = null;
  /** Pills drawn in the last pass (diagnostics / tests). */
  public pills = 0;
  /** A fit animation is running until this time (ms): a pan waits for it (flyTo would override it). */
  private flyingUntil = 0;
  private panTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private map: L.Map,
    private handlers: DiscoverHandlers,
  ) {
    this.ring.addTo(map);
    this.pins.addTo(map);
    map.on('moveend', this.render);
  }

  private dead = false;
  private get live(): boolean {
    return !this.dead && isMapAlive(this.map);
  }

  destroy(): void {
    this.dead = true;
    clearTimeout(this.panTimer);
    this.map.off('moveend', this.render);
    this.ring.remove();
    this.pins.remove();
  }

  update(d: DiscoverDraw): void {
    if (!this.live) return;
    this.d = d;
    this.ring.clearLayers();
    const ink = cssVar('--ink');
    L.circle([d.stay.lat, d.stay.lng], {
      radius: d.radiusKm * 1000,
      color: ink,
      weight: 1.2,
      dashArray: '2 7',
      fillColor: ink,
      fillOpacity: 0.04,
      interactive: false,
    }).addTo(this.ring);
    this.render();
  }

  private pill(r: Row, d: DiscoverDraw): { html: string; label: string } {
    const sel = d.selId === r.id || d.hotId === r.id ? ' sel' : '';
    let text = '';
    if (d.ratings) text = typeof r.d.rating === 'number' && r.d.rating > 0 ? r.d.rating.toFixed(1) : ''; // numbers only reach the markup
    else text = ['', '•', '••', '•••'][bandDots(r.d.popularity)] ?? '';
    return {
      html: `<div class="cand${sel}${text ? '' : ' nb'}">${iconSvg(r.d.category, 12)}${text}</div>`,
      label: r.d.name,
    };
  }

  private render = (): void => {
    const d = this.d;
    if (!this.live) return;
    this.pins.clearLayers();
    this.pills = 0;
    if (!d) return;
    const add = (at: LatLng, html: string | HTMLElement, size: number, z: number, id: string | null, title: string, interactive = true): void => {
      const m = L.marker([at.lat, at.lng], { icon: icon(html, size), zIndexOffset: z, interactive, keyboard: false, title: interactive ? title : '' });
      if (id) m.on('click', () => this.handlers.onSelect(id));
      m.addTo(this.pins);
    };
    for (const p of d.saved) {
      if (!p.coords) continue;
      const hot = d.selId === p.id || d.hotId === p.id ? ' hot' : '';
      add(p.coords, `<div class="pin dot ${p.mustSee ? 'must' : ''}${hot}">${p.mustSee ? '★' : ''}</div>`, p.mustSee ? 20 : 14, 300, p.id, p.name);
    }
    const view = this.map.getBounds().pad(0.15);
    let n = 0;
    const total = d.rows.length;
    d.rows.forEach((r, i) => {
      const selected = d.selId === r.id;
      if (!selected && (n >= MAX_PILLS || !view.contains([r.coords.lat, r.coords.lng]))) return;
      n++;
      const { html, label } = this.pill(r, d);
      add(r.coords, html, 24, selected ? 1000 : total - i, r.id, label);
    });
    this.pills = n;
    add(d.stay, markup('<div class="pin stay">H</div>', (r) => (r.style.cursor = 'default')), 32, 900, null, '', false);
  };

  /** Frame the radius around the stay, clear of the panel on the left. */
  fit(stay: LatLng, radiusKm: number): void {
    if (!this.live) return;
    const r = radiusKm / 111;
    const k = 1 / Math.cos((stay.lat * Math.PI) / 180);
    const panel = document.getElementById('panel');
    const left = panel ? panel.getBoundingClientRect().right + 34 : 70;
    this.flyingUntil = Date.now() + 800;
    this.map.flyToBounds(
      [
        [stay.lat - r, stay.lng - r * k],
        [stay.lat + r, stay.lng + r * k],
      ],
      { paddingTopLeft: [left, 100], paddingBottomRight: [70, 60], duration: 0.7 },
    );
  }

  /** Pan so the pin sits centred between the left panel and the detail sheet. */
  panToCentre(at: LatLng): void {
    clearTimeout(this.panTimer);
    if (!this.live) return;
    const wait = this.flyingUntil - Date.now();
    if (wait > 0) {
      this.panTimer = setTimeout(() => this.panToCentre(at), wait + 30);
      return;
    }
    const panel = document.getElementById('panel');
    const sheet = document.getElementById('sheet');
    const box = this.map.getContainer().getBoundingClientRect();
    const left = panel ? panel.getBoundingClientRect().right : box.left;
    const right = sheet && sheet.offsetWidth ? sheet.getBoundingClientRect().left : box.right;
    const cx = (left + right) / 2 - box.left;
    const pt = this.map.latLngToContainerPoint([at.lat, at.lng]);
    this.map.panBy([pt.x - cx, pt.y - box.height / 2 - 30]);
  }
}

