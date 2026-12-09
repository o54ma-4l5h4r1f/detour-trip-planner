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
import { PlanLayer, planFitPoints } from './planLayer';
import { getEngine } from '../state/engine';
import { planDayOf } from '../state/tripSelectors';
import { disposeMap, isMapAlive, setMap } from './mapRegistry';
import { isPhone } from '../lib/phone';
import { useSheet } from '../state/sheet';
import { buildPlacePopup } from './popupFor';

declare global {
  interface Window {
    /** Dev/test hook: diagnostics about the map. */
    __detourMap?: { drawn: () => number; zoom: () => number; planLines: () => number; realLegs: () => number; center: () => [number, number] };
  }
}

/** Left padding so the map content clears the floating panel. */
function panelPad(): number {
  if (isPhone()) return 20; // the panel is a bottom sheet there, and the map is only the part above it
  const panel = document.getElementById('panel');
  const card = panel?.querySelector('.card');
  return card && panel && getComputedStyle(panel).display !== 'none' ? panel.offsetWidth + 50 : 70;
}

/** Pixels a popup needs above its pin (type / must-see / stay / move-to rows). */
const POPUP_ROOM = 230;
/** Phone: height the detail card (and the gap above the sheet) takes at the bottom of the map. */
const PHONE_CARD_ROOM = 230;

export function MapView() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pins = useRef<PinLayer | null>(null);
  const borders = useRef<BorderLayer | null>(null);
  const planLayer = useRef<PlanLayer | null>(null);
  const popup = useRef<{ popup: L.Popup; id: string; key: string } | null>(null);
  const placeRefs = useRef(new WeakMap<Place, number>());
  const [world, setWorld] = useState<WorldFeature[] | null>(null);
  const [hires, setHires] = useState<Map<string, WorldFeature>>(new Map());

  const s = useStore();
  const { places, countries, cities, cats, lists, step, theme, pinMode, hotId, hoverCC, hoverCity, focusPlace, plan, stays, settings, planView, scopeKey } = s;
  const active = step === 'explore';
  const visible = step !== 'import';
  /** Setup and Plan show the trip: routes, stays and numbered pins instead of the saved-place pins. */
  const planning = step === 'setup' || step === 'plan';
  const tripStep = planning || step === 'discover';

  const sel = useMemo(() => ({ places, countries, cities, cats, lists }), [places, countries, cities, cats, lists]);

  /** Opens (or refreshes) the popup for a place. */
  const showPopup = (pl: Place): void => {
    const map = mapRef.current;
    if (!map || !pl.coords) return;
    // phone: the details are a card on top of the sheet (a map popup would sit behind it)
    if (isPhone()) {
      useSheet.getState().openDetail(pl.id);
      return;
    }
    const st = useStore.getState();
    const isStay = st.stays.some((x) => x.placeId === pl.id);
    const day = st.step === 'setup' || st.step === 'plan' ? planDayOf(st.plan, pl.id) : null;
    const days = st.plan?.days.length ?? 0;
    let ver = placeRefs.current.get(pl);
    if (ver === undefined) placeRefs.current.set(pl, (ver = Math.random()));
    const key = `${ver}|${isStay}|${day}|${days}`;
    const make = (): HTMLElement => buildPlacePopup(pl);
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
  /** A pin click either places the stay (pick mode) or opens the popup. */
  const onPlace = (pl: Place): void => {
    const st = useStore.getState();
    if (st.pick && pl.coords) {
      mapRef.current?.closePopup();
      st.placeStay({ name: pl.name, coords: pl.coords, placeId: pl.id });
    } else showPopup(pl);
  };
  const onPlaceRef = useRef(onPlace);
  onPlaceRef.current = onPlace;

  // map lifecycle
  useEffect(() => {
    if (!el.current) return;
    const map = createMap(el.current);
    mapRef.current = map;
    setMap(map);
    pins.current = new PinLayer(map, { onPlace: (p) => onPlaceRef.current(p) });
    planLayer.current = new PlanLayer(map, {
      onPlace: (p) => onPlaceRef.current(p),
      onStayMoved: (i, at) => useStore.getState().moveStayTo(i, at),
    });
    // stay placement: a click on empty map makes a custom stay
    // phone: the map is the part above the bottom sheet, so its size follows the sheet
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => isPhone() && isMapAlive(map) && map.invalidateSize({ pan: false })) : null;
    ro?.observe(el.current);
    map.on('click', (e: L.LeafletMouseEvent) => {
      const st = useStore.getState();
      if (st.pick) st.placeStay({ name: 'Custom stay', coords: { lat: e.latlng.lat, lng: e.latlng.lng } });
    });
    borders.current = new BorderLayer(map, (cc) => useStore.getState().toggleCountry(cc));
    window.__detourMap = {
      drawn: () => pins.current?.drawn ?? 0,
      planLines: () => planLayer.current?.lines ?? 0,
      realLegs: () => planLayer.current?.realLegs ?? 0,
      zoom: () => (isMapAlive(map) ? map.getZoom() : 0),
      center: () => {
        const c = isMapAlive(map) ? map.getCenter() : { lat: 0, lng: 0 };
        return [c.lat, c.lng];
      },
    };
    // world.json is large: fetch after first paint
    const t = setTimeout(() => {
      loadWorld()
        .then((w) => setWorld(w.features))
        .catch(() => undefined);
    }, 50);
    return () => {
      clearTimeout(t);
      ro?.disconnect();
      mapRef.current = null;
      popup.current = null;
      delete window.__detourMap;
      setMap(null);
      pins.current?.destroy();
      planLayer.current?.destroy();
      borders.current?.destroy();
      pins.current = planLayer.current = borders.current = null;
      disposeMap(map);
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
    b.drawBorders({ withPlaces, selected: countries, hoverCC: active ? hoverCC : null, world, hires, planning: tripStep });
  }, [visible, active, tripStep, world, withPlaces, countries, hoverCC, hires, theme]);

  // pins
  useEffect(() => {
    const layer = pins.current;
    if (!layer) return;
    // Discover draws its own dots (screens/discover, map/discoverLayer)
    if (!visible || planning || step === 'discover') return layer.clear();
    const any = anyCountry(sel);
    layer.update(
      places.filter((p) => p.coords).map((place) => ({ place, state: pinState(sel, place, any) })),
      pinMode,
      hotId,
    );
  }, [visible, planning, step, sel, places, pinMode, hotId]);


  // plan: rings, routes, pins, stays
  useEffect(() => {
    const layer = planLayer.current;
    if (!layer) return;
    if (!planning || !plan || !stays.length) return layer.clear();
    const trip = useStore.getState();
    layer.update({
      plan,
      places: trip.places,
      stays,
      settings,
      view: planView,
      pinMode,
      routes: getEngine().routes,
    });
  }, [planning, plan, stays, settings.walkLimitMin, planView, pinMode, theme, places]);

  // list hover/focus highlights the pin of the plan
  useEffect(() => {
    planLayer.current?.setHot(planning ? hotId : null);
  }, [planning, hotId]);

  // fit the plan (on entering a step or switching day view, not on every re-plan)
  const hasPlan = !!plan;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !planning) return;
    const t = setTimeout(() => {
      if (!isMapAlive(map)) return;
      const st = useStore.getState();
      let pts: Array<[number, number]> = st.plan ? planFitPoints({ plan: st.plan, places: st.places, stays: st.stays, view: st.planView }) : [];
      if (!pts.length) {
        pts = selectScope({ places: st.places, countries: st.countries, cities: st.cities, cats: st.cats, lists: st.lists })
          .filter((p) => p.coords)
          .map((p) => [p.coords!.lat, p.coords!.lng] as [number, number]);
      }
      if (!pts.length) return;
      const board = st.step === 'plan' && st.planView === 'board';
      const boardH = document.getElementById('board')?.offsetHeight || Math.max(innerHeight * 0.58, Math.min(480, innerHeight - 92));
      map.flyToBounds(pts, {
        paddingTopLeft: board ? [60, 90] : [panelPad(), 100],
        paddingBottomRight: board ? [60, boardH + 30] : [70, 60],
        maxZoom: 15,
        duration: 0.7,
      });
    }, 60);
    return () => clearTimeout(t);
  }, [planning, step, planView, scopeKey, hasPlan]);

  // keyboard stay placement: Esc cancels, Enter confirms, arrows nudge the stay being moved
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const st = useStore.getState();
      const map = mapRef.current;
      if (!st.pick || !map) return;
      if (e.key === 'Escape') {
        st.cancelPick();
        return;
      }
      const idx = st.pick.index;
      if (idx === null || !st.stays[idx]) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        st.confirmPick();
        return;
      }
      const dir: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      const d = dir[e.key];
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (!d || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.shiftKey ? 60 : 14;
      const cur = st.stays[idx]!.coords;
      const pt = map.latLngToContainerPoint([cur.lat, cur.lng]).add([d[0] * step, d[1] * step]);
      const ll = map.containerPointToLatLng(pt);
      st.moveStayTo(idx, { lat: ll.lat, lng: ll.lng });
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, []);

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
    const t = setTimeout(() => {
      if (!isMapAlive(map)) return;
      map.flyToBounds(pts, {
        paddingTopLeft: [panelPad(), 100],
        paddingBottomRight: [70, 60],
        maxZoom: 15,
        duration: 0.7,
      });
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey]);

  // fly to a place chosen in the list
  useEffect(() => {
    const map = mapRef.current;
    if (!isMapAlive(map) || !focusPlace) return;
    const pl = useStore.getState().places.find((p) => p.id === focusPlace.id);
    if (!pl?.coords) return;
    const invoker = document.activeElement as HTMLElement | null;
    showPopupRef.current(pl);
    if (focusPlace.kb) {
      // keyboard users: the popup (type, must-see, stay here, move) takes focus; Esc/close returns it
      const pop = popup.current?.popup;
      const first = pop?.getElement()?.querySelector<HTMLElement>('select, button');
      first?.focus({ preventScroll: true });
      pop?.getElement()?.addEventListener('keydown', (e) => {
        if ((e as KeyboardEvent).key === 'Escape') pop.close();
      });
      pop?.once('remove', () =>
        setTimeout(() => {
          const a = document.activeElement;
          if ((!a || a === document.body || a.closest('.leaflet-popup')) && invoker?.isConnected) invoker.focus();
        }, 0),
      );
    }
    const zoom = Math.max(map.getZoom(), 15);
    if (isPhone()) {
      // the sheet has just gone to its small stop: the map is taller now. The pin goes in the middle of what the card does not cover
      map.invalidateSize({ animate: false });
      const sz = map.getSize();
      const cyP = (76 + Math.max(120, sz.y - PHONE_CARD_ROOM)) / 2;
      const to = map.unproject(map.project(L.latLng(pl.coords.lat, pl.coords.lng), zoom).add([0, sz.y / 2 - cyP]), zoom);
      map.flyTo(to, zoom, { duration: 0.6 });
      return;
    }
    // put the pin where its popup (above the pin) fits the part of the map no card covers:
    // right of the panel, left of the Discover sheet, above the planning board
    const at = L.latLng(pl.coords.lat, pl.coords.lng);
    const size = map.getSize();
    const rect = (id: string): DOMRect | null => {
      const e = document.getElementById(id);
      return e && getComputedStyle(e).display !== 'none' ? e.getBoundingClientRect() : null;
    };
    const sheet = rect('sheet');
    const board = rect('board');
    const left = panelPad();
    const right = sheet ? sheet.left - 16 : size.x - 16;
    const top = 76;
    const bottom = (board ? board.top : size.y) - 16;
    const cx = (left + right) / 2;
    const cy = Math.min(bottom - 30, Math.max((top + bottom) / 2, top + POPUP_ROOM));
    const target = map.unproject(map.project(at, zoom).add([size.x / 2 - cx, size.y / 2 - cy]), zoom);
    map.flyTo(target, zoom, { duration: 0.6 });
  }, [focusPlace]);

  useEffect(() => {
    const map = mapRef.current;
    if (isMapAlive(map)) map.closePopup();
  }, [visible, step]);

  void scopeIds;
  void cityKey;
  return <div id="map" ref={el} />;
}
