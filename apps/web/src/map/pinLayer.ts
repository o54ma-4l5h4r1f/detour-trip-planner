import L from 'leaflet';
import { isMapAlive } from './mapRegistry';
import Supercluster, { type ClusterProperties } from 'supercluster';
import type { Place } from '@detour/shared';
import { iconSvg } from '../lib/icons';
import { markup } from './dom';
import { pinShape } from '../lib/lists';
import type { PinState } from '../state/selectors';

export interface PinItem {
  place: Place;
  state: PinState;
}
type Props = { id: string; a: number };
type ClusterProps = { a: number };

export interface PinLayerHandlers {
  onPlace(place: Place): void;
}

const divIcon = (html: string | HTMLElement, size: number): L.DivIcon =>
  L.divIcon({ className: '', html, iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });

/** Draws only what is in view; clusters with supercluster when zoomed out. */
export class PinLayer {
  private group: L.LayerGroup;
  private index = this.newIndex();
  private items = new Map<string, PinItem>();
  private mode: 'numbers' | 'icons' = 'numbers';
  private hot: string | null = null;
  /** Number of markers drawn in the last pass (diagnostics / tests). */
  public drawn = 0;

  constructor(
    private map: L.Map,
    private handlers: PinLayerHandlers,
  ) {
    this.group = L.layerGroup().addTo(map);
    map.on('moveend', this.render);
  }

  private newIndex(): Supercluster<Props, ClusterProps> {
    return new Supercluster<Props, ClusterProps>({
      radius: 46,
      maxZoom: 16,
      map: (p) => ({ a: p.a }),
      reduce: (acc, p) => {
        acc.a += p.a;
      },
    });
  }

  private dead = false;

  destroy(): void {
    this.dead = true;
    this.map.off('moveend', this.render);
    this.group.remove();
  }

  clear(): void {
    // forget the points too: a later moveend must not draw them (or hit an unloaded index)
    this.items = new Map();
    this.index = this.newIndex().load([]);
    this.group.clearLayers();
    this.drawn = 0;
  }

  update(items: PinItem[], mode: 'numbers' | 'icons', hot: string | null): void {
    this.mode = mode;
    this.hot = hot;
    this.items = new Map(items.map((i) => [i.place.id, i]));
    this.index = this.newIndex().load(
      items
        .filter((i) => i.place.coords)
        .map((i) => ({
          type: 'Feature' as const,
          properties: { id: i.place.id, a: i.state === 'active' || i.state === 'must' ? 1 : 0 },
          geometry: { type: 'Point' as const, coordinates: [i.place.coords!.lng, i.place.coords!.lat] },
        })),
    );
    this.render();
  }

  private pinHtml(item: PinItem): { html: string; size: number; z: number } {
    const { place, state } = item;
    const hot = this.hot === place.id ? ' hot' : '';
    const cls = state === 'active' ? '' : state;
    const z = state === 'off' ? 0 : state === 'hollow' ? 100 : 500;
    if (this.mode === 'icons' && state !== 'off') {
      return { html: `<div class="pin ic ${cls}${hot}">${iconSvg(place.category, 13)}</div>`, size: 24, z };
    }
    const must = state === 'must';
    const shape = pinShape(place);
    return { html: `<div class="pin dot ${cls}${shape ? ` ${shape}` : ''}${hot}">${must ? '★' : ''}</div>`, size: must ? 20 : 14, z };
  }

  private render = (): void => {
    if (this.dead || !isMapAlive(this.map)) return;
    this.group.clearLayers();
    const b = this.map.getBounds().pad(0.25);
    const bbox: [number, number, number, number] = [
      Math.max(-180, b.getWest()),
      Math.max(-85, b.getSouth()),
      Math.min(180, b.getEast()),
      Math.min(85, b.getNorth()),
    ];
    const zoom = Math.round(this.map.getZoom());
    const nodes = this.index.getClusters(bbox, zoom);
    this.drawn = nodes.length;
    for (const n of nodes) {
      const [lng, lat] = n.geometry.coordinates as [number, number];
      const props = n.properties as Partial<ClusterProperties> & Partial<ClusterProps> & Partial<Props>;
      if (props.cluster) {
        const count = props.point_count ?? 0;
        const size = count < 10 ? 32 : count < 50 ? 38 : 46;
        const m = L.marker([lat, lng], {
          icon: divIcon(
            markup(`<div class="cluster${props.a ? '' : ' off'}">${Math.round(count)}</div>`, (r) => (r.style.fontSize = `${size > 38 ? 13 : 12}px`)),
            size,
          ),
          zIndexOffset: props.a ? 400 : 50,
          keyboard: false,
          title: `${count} places, zoom in`,
        });
        const id = props.cluster_id as number;
        m.on('click', () => this.map.flyTo([lat, lng], Math.min(this.index.getClusterExpansionZoom(id), 18), { duration: 0.5 }));
        m.addTo(this.group);
      } else {
        const item = this.items.get(props.id ?? '');
        if (!item) continue;
        const { html, size, z } = this.pinHtml(item);
        const m = L.marker([lat, lng], { icon: divIcon(html, size), zIndexOffset: z, keyboard: false, title: item.place.name });
        m.on('click', () => this.handlers.onPlace(item.place));
        m.addTo(this.group);
      }
    }
  };
}
