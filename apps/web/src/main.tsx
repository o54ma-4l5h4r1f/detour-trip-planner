import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'leaflet/dist/leaflet.css';
import './styles/prototype.css';
import './styles/app.css';
import { App } from './App';
import { hydrate, startPersisting } from './state/persist';
import { startEnrichment } from './services/enrichRuntime';
import { checkShareHash } from './services/shareIntake';

hydrate();
startPersisting();
checkShareHash(); // a trip in the URL fragment waits for the user's OK in the Import veil
startEnrichment();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
