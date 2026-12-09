import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import { TopBar } from './components/TopBar';
import { ImportScreen } from './screens/ImportScreen';
import { PickBar } from './components/PickBar';
import { googleConfigured } from './services/google/config';
import { loadEngine } from './state/engine';
import { useIsPhone } from './lib/phone';
import { useSheet, type SheetStop } from './state/sheet';
import { wirePrint } from './lib/itinerary/print';
import { PersistNote } from './components/PersistNote';
import { UndoHost } from './components/UndoRedo';
import { selectScope } from './state/selectors';
import { STEPS, useStore, type Step } from './state/store';
import { syntheticPlaces } from './lib/synthetic';
import { disablePersistence } from './state/persist';
import { checkShareHash } from './services/shareIntake';

/** Everything past the Import screen is its own chunk (see `Quiet panel` below for the fallback). */
function lazyNamed<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K): ComponentType & { preload(): Promise<unknown> } {
  let loaded: ComponentType | null = null;
  let p: Promise<ComponentType> | null = null;
  const preload = (): Promise<ComponentType> => (p ??= load().then((m) => (loaded = m[name])));
  const Lazy = lazy(() => preload().then((c) => ({ default: c })));
  // once the chunk is here (preloaded while idle) the screen renders at once, with no Suspense round trip
  const Screen: ComponentType = () => {
    const C = loaded;
    return C ? <C /> : <Lazy />;
  };
  return Object.assign(Screen, { preload });
}
const ExploreScreen = lazyNamed(() => import('./screens/ExploreScreen'), 'ExploreScreen');
const DiscoverScreen = lazyNamed(() => import('./screens/discover/DiscoverScreen'), 'DiscoverScreen');
/** Idle on Import: fetch what opens next (Explore's panel). */
export const preloadExplore = (): Promise<unknown> => ExploreScreen.preload();
const SetupScreen = lazyNamed(() => import('./screens/SetupScreen'), 'SetupScreen');
const PlanScreen = lazyNamed(() => import('./screens/plan/PlanScreen'), 'PlanScreen');
const GoogleConfirm = lazyNamed(() => import('./components/GoogleConfirm'), 'GoogleConfirm');
const PrintItinerary = lazyNamed(() => import('./components/PrintItinerary'), 'PrintItinerary');
const SheetHandle = lazyNamed(() => import('./components/PhoneChrome'), 'SheetHandle');
const PhoneDetail = lazyNamed(() => import('./components/PhoneChrome'), 'PhoneDetail');
const MapView = lazyNamed(() => import('./map/MapView'), 'MapView');

wirePrint();

/**
 * Fallback of a screen chunk that is still loading: the panel's own box with the prototype's skeleton bars, so nothing
 * moves when the screen arrives. Not focusable; the control that was used to get here keeps focus.
 */
function PanelSkeleton() {
  return (
    <div id="panel">
      <section className="card" aria-busy="true" aria-label="Loading">
        <div className="phead">
          <div className="rc sk" aria-hidden="true">
            <div className="bar" style={{ width: '60%', height: 22 }} />
            <div className="bar s" style={{ width: '85%' }} />
            <div className="bar s" style={{ width: '70%' }} />
          </div>
        </div>
      </section>
    </div>
  );
}

const isStep = (v: string): v is Step => STEPS.some((s) => s.key === v);

function skipToMap(e: { preventDefault(): void }): void {
  e.preventDefault();
  document.getElementById('map')?.focus();
}

export function App() {
  const { step, theme, hydrated, places, setStep } = useStore();

  // layout effect: the map's redraw effects (children) must see the new theme variables
  useLayoutEffect(() => {
    document.body.dataset.theme = theme;
  }, [theme]);

  // dev only: ?synthetic=600 loads a fake dataset (never persisted)
  useEffect(() => {
    if (!hydrated || !import.meta.env.DEV) return;
    const n = Number(new URLSearchParams(location.search).get('synthetic'));
    if (n > 0) {
      disablePersistence();
      useStore.getState().loadImport(syntheticPlaces(Math.min(n, 5000)), [], {
        total: n, withCoords: n, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0,
      });
      useStore.getState().setStep('explore');
    }
  }, [hydrated]);

  // mirror the step to location.hash
  useEffect(() => {
    if (!hydrated) return;
    const want = `#/${step}`;
    if (location.hash !== want) history.replaceState(null, '', want);
  }, [step, hydrated]);
  useEffect(() => {
    const onHash = (): void => {
      if (location.hash.startsWith('#t=')) return checkShareHash(); // a shared link pasted into this tab
      const k = location.hash.replace(/^#\//, '');
      const st = useStore.getState();
      if (isStep(k) && k !== st.step && (k === 'import' || st.places.length > 0)) setStep(k);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, [setStep]);

  const phone = useIsPhone();
  const planView = useStore((x) => x.planView);
  const discoverSel = useStore((x) => x.discoverSel);
  const pick = useStore((x) => x.pick);
  const hasPlaces = places.length > 0;
  const hasPlan = useStore((x) => !!x.plan);
  // past Import the map and the planner are needed: start loading them as soon as there is something to show
  const [mapWanted, setMapWanted] = useState(false);
  useEffect(() => {
    if (!hasPlaces) return;
    void loadEngine();
    setMapWanted(true);
    // the rest of the flow, once the browser is idle: opening a step then does not wait for its chunk
    const t = setTimeout(() => {
      for (const c of [ExploreScreen, SetupScreen, PlanScreen, DiscoverScreen]) void c.preload().catch(() => undefined);
      void import('./screens/board/BoardView').catch(() => undefined);
    }, 300);
    return () => clearTimeout(t);
  }, [hasPlaces]);

  const stEarly = useStore.getState();
  const noScopeEarly = (step === 'discover' || step === 'setup' || step === 'plan') && selectScope(stEarly).length === 0;
  const eff: Step = places.length === 0 ? 'import' : noScopeEarly ? 'explore' : step;
  const board = eff === 'plan' && planView === 'board';
  /** The phone's bottom sheet is there on every screen that has a panel (not Import, the board, or the Discover detail). */
  const sheetOn = phone && hydrated && eff !== 'import' && !board && !(eff === 'discover' && discoverSel !== null);
  useLayoutEffect(() => {
    document.body.toggleAttribute('data-sheet-on', sheetOn);
    return () => document.body.removeAttribute('data-sheet-on');
  }, [sheetOn]);
  // a new screen starts with the half-height sheet and no detail card
  useEffect(() => {
    const sh = useSheet.getState();
    sh.closeDetail();
    sh.setStop('half');
  }, [eff, planView]);
  // placing a stay: the sheet gets out of the way so the map can be tapped, and comes back afterwards
  const before = useRef<SheetStop | null>(null);
  useEffect(() => {
    const sh = useSheet.getState();
    if (pick && phone) {
      before.current = sh.stop;
      sh.setStop('peek');
    } else if (before.current) {
      sh.setStop(before.current);
      before.current = null;
    }
  }, [pick !== null, phone]);

  if (!hydrated) return null;
  const st = useStore.getState();
  const noScope = (step === 'discover' || step === 'setup' || step === 'plan') && selectScope(st).length === 0;
  const effective: Step = places.length === 0 ? 'import' : noScope ? 'explore' : step;
  return (
    <>
      <a href="#map" className="skip" onClick={skipToMap}>
        Skip to map
      </a>
      <TopBar />
      <PickBar />
      <PersistNote />
      <UndoHost />
      {effective === 'import' && <ImportScreen />}
      {effective !== 'import' && (
        <Suspense fallback={<PanelSkeleton />}>
          {effective === 'explore' && <ExploreScreen />}
          {effective === 'setup' && <SetupScreen />}
          {effective === 'discover' && <DiscoverScreen />}
          {effective === 'plan' && <PlanScreen />}
        </Suspense>
      )}
      {googleConfigured() && hasPlaces && (
        <Suspense fallback={null}>
          <GoogleConfirm />
        </Suspense>
      )}
      {hasPlan && (
        <Suspense fallback={null}>
          <PrintItinerary />
        </Suspense>
      )}
      {phone && (
        <Suspense fallback={null}>
          {sheetOn && <SheetHandle />}
          <PhoneDetail />
        </Suspense>
      )}
      {/* last in the DOM: top bar, panel and sheet come before the map in Tab order */}
      {mapWanted || effective !== 'import' ? (
        <Suspense fallback={<div id="map" tabIndex={-1} />}>
          <MapView />
        </Suspense>
      ) : (
        <div id="map" tabIndex={-1} />
      )}
    </>
  );
}
