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
import { App } from './App';
import { hydrate, startPersisting } from './state/persist';
import { startEnrichment } from './services/enrichRuntime';
import { googleConfigured } from './services/google/config';
import { startGoogleSaved } from './services/google/saved';
import { trackInteraction } from './state/interaction';
import { checkShareHash } from './services/shareIntake';

hydrate();
startPersisting();
checkShareHash(); // a trip in the URL fragment waits for the user's OK in the Import veil
startEnrichment();
if (googleConfigured()) startGoogleSaved();
trackInteraction();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
