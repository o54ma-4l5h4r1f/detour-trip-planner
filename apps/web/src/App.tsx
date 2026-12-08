import { useEffect } from 'react';
import { MapView } from './map/MapView';
import { TopBar } from './components/TopBar';
import { ImportScreen } from './screens/ImportScreen';
import { ExploreScreen } from './screens/ExploreScreen';
import { PlaceholderScreen } from './screens/PlaceholderScreen';
import { STEPS, useStore, type Step } from './state/store';
import { syntheticPlaces } from './lib/synthetic';
import { disablePersistence } from './state/persist';

const isStep = (v: string): v is Step => STEPS.some((s) => s.key === v);

export function App() {
  const { step, theme, hydrated, places, setStep } = useStore();

  useEffect(() => {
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
      const k = location.hash.replace(/^#\//, '');
      const st = useStore.getState();
      if (isStep(k) && k !== st.step && (k === 'import' || st.places.length > 0)) setStep(k);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, [setStep]);

  if (!hydrated) return null;
  const effective: Step = places.length === 0 ? 'import' : step;
  return (
    <>
      <MapView />
      <TopBar />
      {effective === 'import' && <ImportScreen />}
      {effective === 'explore' && <ExploreScreen />}
      {effective !== 'import' && effective !== 'explore' && <PlaceholderScreen step={effective} />}
    </>
  );
}
