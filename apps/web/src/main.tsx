import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// self-hosted fonts (SIL OFL): the weights/styles of the prototype's Google Fonts link, latin + latin-ext only
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-ext-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import '@fontsource/instrument-serif/latin-ext-400-italic.css';
import '@fontsource/schibsted-grotesk/latin-400.css';
import '@fontsource/schibsted-grotesk/latin-ext-400.css';
import '@fontsource/schibsted-grotesk/latin-500.css';
import '@fontsource/schibsted-grotesk/latin-ext-500.css';
import '@fontsource/schibsted-grotesk/latin-600.css';
import '@fontsource/schibsted-grotesk/latin-ext-600.css';
import '@fontsource/schibsted-grotesk/latin-700.css';
import '@fontsource/schibsted-grotesk/latin-ext-700.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-ext-400.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-ext-600.css';
import 'leaflet/dist/leaflet.css';
import './styles/prototype.css';
import './styles/app.css';
import { App, preloadExplore } from './App';
import { hydrate, startPersisting } from './state/persist';
import { googleConfigured } from './services/google/config';
import { useStore } from './state/store';
import { loadEngine } from './state/engine';
import { trackInteraction } from './state/interaction';
import { checkShareHash } from './services/shareIntake';

hydrate();
startPersisting();
checkShareHash(); // a trip in the URL fragment waits for the user's OK in the Import veil
// background lookups (and the optional Google ratings) are separate chunks, started once there are places to look up
function startBackground(): void {
  void import('./services/enrichRuntime').then((m) => m.startEnrichment());
  if (googleConfigured()) void import('./services/google/saved').then((m) => m.startGoogleSaved());
}
if (useStore.getState().places.length > 0 || useStore.getState().unresolved.length > 0) startBackground();
else {
  const off = useStore.subscribe((s) => {
    if (s.places.length === 0 && s.unresolved.length === 0) return;
    off();
    startBackground();
  });
}
trackInteraction();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// when the browser is idle on Import, fetch what the next steps need (Explore's panel, the map, the planner), so that
// opening them after a file is chosen does not wait for the network
const idle = (f: () => void): void => (typeof requestIdleCallback === 'function' ? void requestIdleCallback(f, { timeout: 600 }) : void setTimeout(f, 600));
idle(() => {
  void preloadExplore().catch(() => undefined);
  void import('./map/MapView').catch(() => undefined);
  void loadEngine().catch(() => undefined);
  void import('./services/importFile').catch(() => undefined);
});
