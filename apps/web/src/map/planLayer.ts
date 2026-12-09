import L from 'leaflet';
import { isMapAlive } from './mapRegistry';
import { stayNodeId, type Leg, type LatLng, type Place, type PlanResult, type Settings, type Stay } from '@detour/shared';
import type { RouteGeometryStore } from '../engine';
import { dayColour, dayInk, dayRouteColour } from '../lib/constants';
import { iconSvg } from '../lib/icons';
import { markup } from './dom';
import type { PinMode } from '../state/store';
import type { PlanView } from '../state/tripSlice';
import { cssVar } from './createMap';

export interface PlanLayerData {
  plan: PlanResult;
  places: Place[];
  stays: Stay[];
  settings: Settings;
  view: PlanView;
  pinMode: PinMode;
  routes: RouteGeometryStore;
}

export interface PlanLayerHandlers {
  onPlace(place: Place): void;
  onStayMoved(index: number, at: LatLng): void;
}

type Pt = [number, number];

const divIcon = (html: string | HTMLElement, size: number): L.DivIcon =>
  L.divIcon({ className: '', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });

/** Distance covered by walking `min` minutes at the prototype's pace (4.8 km/h, 1.3 detour factor), in metres. */
export const walkRadiusM = (min: number): number => ((min / 60) * 4.8) / 1.3 * 1000;

/** Points the map should show for a plan view: the day (or all days) plus the stays it uses. */
export function planFitPoints(d: Pick<PlanLayerData, 'plan' | 'places' | 'stays' | 'view'>): Pt[] {
  const byId = new Map(d.places.map((p) => [p.id, p]));
  const stayById = new Map(d.stays.map((s) => [s.id, s]));
  const pts: Pt[] = [];
  const one = typeof d.view === 'number' ? d.plan.days[d.view] : undefined;
  const ids = one ? (d.plan.assignments[one.index]?.placeIds ?? []) : d.plan.assignments.flatMap((a) => a.placeIds);
  for (const id of ids) {
    const c = byId.get(id)?.coords;
    if (c) pts.push([c.lat, c.lng]);
  }
  const stays = one ? [stayById.get(one.startStayId), stayById.get(one.endStayId)] : d.stays;
  for (const s of stays) if (s) pts.push([s.coords.lat, s.coords.lng]);
  return pts;
}

/**
 * The plan on the map: walking-limit rings, per-day routes (fallback shape at once, real road/path
 * geometry swapped in when it arrives), numbered pins, leftover dots and draggable stay markers.
 */
export class PlanLayer {
  private rings = L.layerGroup();
  private routes = L.layerGroup();
  private pins = L.layerGroup();
  /** Place pins by id, for the list-hover highlight. */
  private markers = new Map<string, L.Marker>();
  private hotId: string | null = null;
  private data: PlanLayerData | null = null;
  private abort: AbortController | null = null;
  private loadTimer: ReturnType<typeof setTimeout> | undefined;
  private redrawTimer: ReturnType<typeof setTimeout> | undefined;
  /** Polylines drawn in the last pass (diagnostics / tests). */
  public lines = 0;
  /** Legs whose real geometry is on the map (diagnostics / tests). */
  public realLegs = 0;

  constructor(
    private map: L.Map,
    private handlers: PlanLayerHandlers,
  ) {
    this.rings.addTo(this.map);
    this.routes.addTo(this.map);
    this.pins.addTo(this.map);
  }

  private dead = false;

  destroy(): void {
    this.dead = true;
    this.clear();
    this.rings.remove();
    this.routes.remove();
    this.pins.remove();
  }

  clear(): void {
    this.abort?.abort();
    this.abort = null;
    clearTimeout(this.loadTimer);
    clearTimeout(this.redrawTimer);
    this.data = null;
    this.rings.clearLayers();
    this.routes.clearLayers();
    this.pins.clearLayers();
    this.markers.clear();
    this.lines = 0;
    this.realLegs = 0;
  }

  /** Scale up the pin of a place hovered/focused in the list (the `.hot` state of the prototype). */
  setHot(id: string | null): void {
    this.hotId = id;
    for (const [mid, m] of this.markers) m.getElement()?.classList.toggle('hot', mid === id);
  }

  update(data: PlanLayerData): void {
    if (this.dead || !isMapAlive(this.map)) return;
    this.data = data;
    this.abort?.abort();
    this.abort = new AbortController();
    this.drawRings();
    this.drawRoutes();
    this.drawPins();
    // real geometry is requested once the plan has settled (sliders and drags produce many plans)
    clearTimeout(this.loadTimer);
    const signal = this.abort.signal;
    this.loadTimer = setTimeout(() => this.loadGeometry(signal), 400);
  }

  private legs(): Array<{ day: number; leg: Leg; from: LatLng; to: LatLng }> {
    const d = this.data;
    if (!d) return [];
    const coord = new Map<string, LatLng>();
    for (const p of d.places) if (p.coords) coord.set(p.id, p.coords);
    for (const s of d.stays) coord.set(stayNodeId(s.id), s.coords);
    const out: Array<{ day: number; leg: Leg; from: LatLng; to: LatLng }> = [];
    for (const day of d.plan.days) {
      for (const leg of [...day.stops.map((s) => s.legIn), day.legBack]) {
        const from = coord.get(leg.fromId);
        const to = coord.get(leg.toId);
        if (!from || !to || (from.lat === to.lat && from.lng === to.lng)) continue;
        out.push({ day: day.index, leg, from, to });
      }
    }
    return out;
  }

  private drawRings(): void {
    this.rings.clearLayers();
    const d = this.data;
    if (!d) return;
    const ink = cssVar('--ink');
    for (const s of d.stays) {
      L.circle([s.coords.lat, s.coords.lng], {
        radius: walkRadiusM(d.settings.walkLimitMin),
        color: ink,
        weight: 1.2,
        dashArray: '2 7',
        fillColor: ink,
        fillOpacity: 0.04,
        interactive: false,
      }).addTo(this.rings);
    }
  }

  private drawRoutes(): void {
    this.routes.clearLayers();
    this.lines = 0;
    this.realLegs = 0;
    const d = this.data;
    if (!d) return;
    const solid = cssVar('--solid');
    const dark = document.body.dataset.theme === 'dark';
    for (const { day, leg, from, to } of this.legs()) {
      const dim = typeof d.view === 'number' && d.view !== day;
      const col = dayRouteColour(day, dark);
      const g = d.routes.peek(leg.mode, from, to);
      if (g.real) this.realLegs++;
      if (leg.mode === 'walk') {
        L.polyline(g.points, { color: col, weight: 6, dashArray: '0.1 11', lineCap: 'round', opacity: dim ? 0.2 : 1, interactive: false }).addTo(this.routes);
        this.lines++;
      } else {
        L.polyline(g.points, { color: solid, weight: 7, opacity: dim ? 0.1 : 0.9, interactive: false }).addTo(this.routes);
        L.polyline(g.points, { color: col, weight: 3, opacity: dim ? 0.2 : 1, interactive: false }).addTo(this.routes);
        this.lines += 2;
      }
    }
  }

  private drawPins(): void {
    this.pins.clearLayers();
    this.markers.clear();
    const d = this.data;
    if (!d) return;
    const byId = new Map(d.places.map((p) => [p.id, p]));
    const put = (p: Place, html: string | HTMLElement, size: number, z: number): void => {
      if (!p.coords) return;
      const m = L.marker([p.coords.lat, p.coords.lng], { icon: divIcon(html, size), zIndexOffset: z, keyboard: false, title: p.name });
      m.on('click', () => this.handlers.onPlace(p));
      m.addTo(this.pins);
      this.markers.set(p.id, m);
    };
    d.plan.assignments.forEach((a, day) => {
      const dim = typeof d.view === 'number' && d.view !== day;
      const col = dayColour(day);
      a.placeIds.forEach((id, i) => {
        const p = byId.get(id);
        if (!p) return;
        const inner = d.pinMode === 'icons' ? iconSvg(p.category, 14) : String(i + 1);
        const pin = markup(`<div class="pin num ${p.mustSee ? 'must' : ''} ${dim ? 'fade' : ''}"><span>${inner}</span></div>`, (r) => {
          r.style.background = col;
          r.style.color = col;
          const s = r.firstElementChild as HTMLElement;
          s.style.color = dayInk(day);
          s.style.display = 'grid';
        });
        put(p, pin, 26, dim ? 0 : 600);
      });
    });
    for (const id of d.plan.leftover) {
      const p = byId.get(id);
      if (p) put(p, '<div class="pin dot off"></div>', 10, 0);
    }
    d.stays.forEach((s, i) => {
      const m = L.marker([s.coords.lat, s.coords.lng], {
        icon: divIcon(`<div class="pin stay">${d.stays.length > 1 ? i + 1 : 'H'}</div>`, 32),
        draggable: true,
        zIndexOffset: 900,
        keyboard: false,
        title: s.name,
      });
      const tip = document.createElement('span');
      tip.textContent = s.name;
      tip.dir = 'auto';
      m.bindTooltip(tip, { className: 'halo', direction: 'top', offset: [0, -18] });
      m.on('dragend', () => {
        const ll = m.getLatLng();
        this.handlers.onStayMoved(i, { lat: ll.lat, lng: ll.lng });
      });
      m.addTo(this.pins);
    });
    this.setHot(this.hotId);
  }

  /** Fetch real geometry (visible day first) and swap it in, without refitting the map. */
  private loadGeometry(signal: AbortSignal): void {
    const d = this.data;
    if (!d || signal.aborted || this.dead) return;
    const focus = typeof d.view === 'number' ? d.view : -1;
    const legs = this.legs()
      .filter((l) => !d.routes.peek(l.leg.mode, l.from, l.to).real)
      .sort((a, b) => Number(b.day === focus) - Number(a.day === focus));
    for (const l of legs) {
      void d.routes.load(l.leg.mode, l.from, l.to, signal).then((g) => {
        if (g.real && !this.dead) this.scheduleRedraw();
      });
    }
  }

  private scheduleRedraw(): void {
    if (this.redrawTimer) return;
    this.redrawTimer = setTimeout(() => {
      this.redrawTimer = undefined;
      if (this.data && !this.dead && isMapAlive(this.map)) this.drawRoutes();
    }, 120);
  }
}
