import { useEffect, useLayoutEffect } from 'react';
import { MapView } from './map/MapView';
import { TopBar } from './components/TopBar';
import { ImportScreen } from './screens/ImportScreen';
import { ExploreScreen } from './screens/ExploreScreen';
import { DiscoverScreen } from './screens/discover/DiscoverScreen';
import { SetupScreen } from './screens/SetupScreen';
import { PlanScreen } from './screens/plan/PlanScreen';
import { PickBar } from './components/PickBar';
import { GoogleConfirm } from './components/GoogleConfirm';
import { PrintItinerary } from './components/PrintItinerary';
import { wirePrint } from './lib/itinerary/print';
import { PersistNote } from './components/PersistNote';
import { selectScope } from './state/selectors';
import { STEPS, useStore, type Step } from './state/store';
import { syntheticPlaces } from './lib/synthetic';
import { disablePersistence } from './state/persist';
import { checkShareHash } from './services/shareIntake';

wirePrint();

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
      {effective === 'import' && <ImportScreen />}
      {effective === 'explore' && <ExploreScreen />}
      {effective === 'setup' && <SetupScreen />}
      {effective === 'discover' && <DiscoverScreen />}
      {effective === 'plan' && <PlanScreen />}
      <GoogleConfirm />
      <PrintItinerary />
      {/* last in the DOM: top bar, panel and sheet come before the map in Tab order */}
      <MapView />
    </>
  );
}
