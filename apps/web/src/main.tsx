import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'leaflet/dist/leaflet.css';
import './styles/prototype.css';
import './styles/app.css';
import { App } from './App';
import { hydrate, startPersisting } from './state/persist';

hydrate();
startPersisting();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
