import { useEffect, useRef, useState } from 'react';
import { ImportError } from '../lib/importer';
import { SharedTripCard } from '../components/SharedTripCard';
import { useStore } from '../state/store';

type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; places: number; countries: number; noCoords: number };

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function ImportScreen() {
  const { places, loadImport, loadTrip, setStep, startOver } = useStore();
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [over, setOver] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function handle(file: File | undefined): Promise<void> {
    if (!file) return;
    setStatus({ kind: 'busy' });
    try {
      const { readImportFile } = await import('../services/importFile'); // parsing, borders and city lookup: only fetched for a file
      const r = await readImportFile(file);
      if (r.kind === 'trip') {
        loadTrip(r.trip); // a Detour trip file: restores the session and opens the plan
        setStatus({ kind: 'idle' });
        return;
      }
      loadImport(r.places, r.unresolved, r.stats);
      setStatus({ kind: 'done', places: r.places.length, countries: r.countries, noCoords: r.unresolved.length });
      timer.current = setTimeout(() => setStep('explore'), 1400);
    } catch (e) {
      setStatus({
        kind: 'error',
        message: e instanceof ImportError ? e.message : 'Something went wrong reading that file. Please try again.',
      });
    }
  }

  return (
    <div id="veil">
      <div className="imp">
        <div>
          <h1 className="serif">
            Every place you’ve starred, <em>finally</em> a trip.
          </h1>
          <p>
            Drop your Google Maps saved places and Detour maps them, lets you narrow down to a country or city, then lays
            out each day — when to leave, what to walk, when you’re back.
          </p>
          <ol>
            <li>
              <i>01</i>
              <span>
                Open{' '}
                <a href="https://takeout.google.com/" target="_blank" rel="noopener">
                  takeout.google.com
                </a>{' '}
                and deselect everything.
              </span>
            </li>
            <li>
              <i>02</i>
              <span>
                Tick <b>Saved</b> and <b>Maps (your places)</b>, then export.
              </span>
            </li>
            <li>
              <i>03</i>
              <span>
                Unzip and drop <b>Saved Places.json</b> here. The file is read in your browser and never uploaded.
              </span>
            </li>
          </ol>
          <p className="mute">
            To add place types, opening hours and photos, Detour sends the names and coordinates of the places <b>you select</b>{' '}
            to public map services (OpenStreetMap, Wikipedia); routes, weather and exchange rates only get coordinates or a
            currency. You can turn this off in the Trip menu.{' '}
            <a href="https://github.com/o54ma-4l5h4r1f/detour-trip-planner#privacy" target="_blank" rel="noopener">
              Details
            </a>
          </p>
        </div>
        <div className="drop">
          <SharedTripCard />
          <label
            className={`dz ${over ? 'over' : ''}`}
            id="dz"
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              void handle(e.dataTransfer.files[0]);
            }}
          >
            <input
              type="file"
              id="file"
              className="sr-only"
              accept=".json,application/json"
              aria-label="Choose Saved Places.json or a Detour trip file"
              onChange={(e) => {
                void handle(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <div className="big serif">Drop Saved Places.json</div>
            <div className="mute">
              or click to choose · <code>.json</code> from Google Takeout, or a saved Detour trip
            </div>
          </label>
          <div role="status" aria-live="polite">
            {status.kind === 'busy' && <div className="note">Reading your places…</div>}
            {status.kind === 'done' && (
              <div className="note ok">
                <b>{plural(status.places, 'place', 'places')}</b> · {plural(status.countries, 'country', 'countries')} ·{' '}
                {status.noCoords} without coordinates
              </div>
            )}
          </div>
          {status.kind === 'error' && (
            <div className="note" role="alert">
              <b>Couldn’t import that file.</b> {status.message}
            </div>
          )}
          {places.length > 0 && (
            <div className="impacts">
              <button type="button" className="btn ghost" onClick={() => setStep('explore')}>
                Back to map
              </button>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  startOver();
                  setStatus({ kind: 'idle' });
                }}
              >
                Start over
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
