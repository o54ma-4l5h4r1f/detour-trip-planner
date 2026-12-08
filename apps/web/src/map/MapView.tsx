import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import type { Place } from '@detour/shared';
import { useStore } from '../state/store';
import { anyCountry, cityKey, pinState, placeCity, selectScope } from '../state/selectors';
import { regionName } from '../lib/regions';
import type { WorldFeature } from '../lib/geo';
import { loadBorder, loadWorld } from '../services/borders';
import { createMap } from './createMap';
import { PinLayer } from './pinLayer';
import { BorderLayer } from './borderLayer';
import { buildPopup } from './popup';

declare global {
  interface Window {
    /** Dev/test hook: diagnostics about the map. */
    __detourMap?: { drawn: () => number; zoom: () => number };
  }
}

/** Left padding so the map content clears the floating panel. */
function panelPad(): number {
  const panel = document.getElementById('panel');
  const card = panel?.querySelector('.card');
  return card && panel && getComputedStyle(panel).display !== 'none' ? panel.offsetWidth + 50 : 70;
}

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pins = useRef<PinLayer | null>(null);
  const borders = useRef<BorderLayer | null>(null);
  const popup = useRef<{ popup: L.Popup; id: string; key: string } | null>(null);
  const placeRefs = useRef(new WeakMap<Place, number>());
  const [world, setWorld] = useState<WorldFeature[] | null>(null);
  const [hires, setHires] = useState<Map<string, WorldFeature>>(new Map());

  const s = useStore();
  const { places, countries, cities, cats, step, theme, pinMode, hotId, hoverCC, hoverCity, focusPlace } = s;
  const active = step === 'explore';
  const visible = step !== 'import';

  const sel = useMemo(() => ({ places, countries, cities, cats }), [places, countries, cities, cats]);

  /** Opens (or refreshes) the popup for a place. */
  const showPopup = (pl: Place): void => {
    const map = mapRef.current;
    if (!map || !pl.coords) return;
    const st = useStore.getState();
    const isCand = st.stayCandidates.some((c) => c.placeId === pl.id);
    let ver = placeRefs.current.get(pl);
    if (ver === undefined) placeRefs.current.set(pl, (ver = Math.random()));
    const key = `${ver}|${isCand}`;
    const make = (): HTMLElement =>
      buildPopup(pl, isCand, { onMustSee: st.toggleMustSee, onCategory: st.setCategory, onStay: st.addStayCandidate });
    if (popup.current?.id === pl.id && map.hasLayer(popup.current.popup)) {
      // only rebuild when something shown in the popup changed (keeps in-flight clicks intact)
      if (popup.current.key !== key) {
        popup.current.popup.setContent(make());
        popup.current.key = key;
      }
      return;
    }
    const p = L.popup({ offset: [0, -6], autoPan: true, autoPanPaddingTopLeft: [panelPad(), 90] })
      .setLatLng([pl.coords.lat, pl.coords.lng])
      .setContent(make());
    p.on('remove', () => {
      if (popup.current?.popup === p) popup.current = null;
    });
    popup.current = { popup: p, id: pl.id, key };
    p.openOn(map);
  };
  const showPopupRef = useRef(showPopup);
  showPopupRef.current = showPopup;

  // map lifecycle
  useEffect(() => {
    if (!el.current) return;
    const map = createMap(el.current);
    mapRef.current = map;
    pins.current = new PinLayer(map, { onPlace: (p) => showPopupRef.current(p) });
    borders.current = new BorderLayer(map, (cc) => useStore.getState().toggleCountry(cc));
    window.__detourMap = { drawn: () => pins.current?.drawn ?? 0, zoom: () => map.getZoom() };
    // world.json is large: fetch after first paint
    const t = setTimeout(() => {
      loadWorld()
        .then((w) => setWorld(w.features))
        .catch(() => undefined);
    }, 50);
    return () => {
      clearTimeout(t);
      pins.current?.destroy();
      borders.current?.destroy();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // refresh popup content when its place changes
  useEffect(() => {
    const cur = popup.current;
    if (!cur) return;
    const pl = places.find((p) => p.id === cur.id);
    if (pl) showPopup(pl);
    else mapRef.current?.closePopup();
  });

  const withPlaces = useMemo(() => [...new Set(places.map((p) => p.countryCode ?? '??'))].filter((c) => c !== '??'), [places]);
  const selectedKey = withPlaces.filter((c) => countries[c]).join(',');

  // hi-res borders on demand
  useEffect(() => {
    for (const cc of selectedKey.split(',').filter(Boolean)) {
      if (hires.has(cc)) continue;
      void loadBorder(cc).then((f) => f && setHires((m) => (m.has(cc) ? m : new Map(m).set(cc, f))));
    }
  }, [selectedKey, hires]);

  // land + borders
  useEffect(() => {
    const b = borders.current;
    if (!b) return;
    if (!visible) return b.clear();
    b.drawLand(world);
    b.drawBorders({ withPlaces, selected: countries, hoverCC: active ? hoverCC : null, world, hires });
  }, [visible, active, world, withPlaces, countries, hoverCC, hires, theme]);

  // pins
  useEffect(() => {
    const layer = pins.current;
    if (!layer) return;
    if (!visible) return layer.clear();
    const any = anyCountry(sel);
    layer.update(
      places.filter((p) => p.coords).map((place) => ({ place, state: pinState(sel, place, any) })),
      pinMode,
      hotId,
    );
  }, [visible, sel, places, pinMode, hotId]);

  // city ring
  useEffect(() => {
    const b = borders.current;
    if (!b) return;
    if (!hoverCity || !active) return b.hideRing();
    const ps = places.filter((p) => p.coords && p.countryCode === hoverCity.cc && placeCity(p) === hoverCity.city);
    b.showRing(
      ps.map((p) => p.coords!),
      `${hoverCity.city} · ${regionName(hoverCity.cc)} · ${ps.length} place${ps.length === 1 ? '' : 's'}`,
    );
  }, [hoverCity, active, places, theme]);

  // fit to the selection
  const scopeIds = useMemo(() => selectScope(sel).length, [sel]);
  const fitKey = `${active}|${selectedKey}|${places.length}`;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !active) return;
    const pts = selectScope(sel)
      .filter((p) => p.coords)
      .map((p) => [p.coords!.lat, p.coords!.lng] as [number, number]);
    if (!pts.length) return;
    const t = setTimeout(
      () =>
        map.flyToBounds(pts, {
          paddingTopLeft: [panelPad(), 100],
          paddingBottomRight: [70, 60],
          maxZoom: 15,
          duration: 0.7,
        }),
      60,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // fly to a place chosen in the list
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focusPlace) return;
    const pl = useStore.getState().places.find((p) => p.id === focusPlace.id);
    if (!pl?.coords) return;
    showPopupRef.current(pl);
    map.flyTo([pl.coords.lat, pl.coords.lng], Math.max(map.getZoom(), 15), { duration: 0.6 });
  }, [focusPlace]);

  useEffect(() => {
    if (!visible || step !== 'explore') mapRef.current?.closePopup();
  }, [visible, step]);

  void scopeIds;
  void cityKey;
  return <div id="map" ref={el} />;
}
