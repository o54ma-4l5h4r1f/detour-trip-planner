import { useEffect, useRef, useState } from 'react';
import { ImportError } from '../lib/importer';
import { filesFromDrop, filesFromInput } from '../services/dropFiles';
import type { PickedFile } from '../services/importFile';
import { SharedTripCard } from '../components/SharedTripCard';
import { useStore } from '../state/store';

type Status =
  | { kind: 'idle' }
  | { kind: 'busy' }
  | { kind: 'error'; message: string }
  | { kind: 'done'; places: number; countries: number; noCoords: number };

interface Pending {
  r: Extract<Awaited<ReturnType<typeof import('../services/importFile').readImportFiles>>, { kind: 'takeout' }>;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function ImportScreen() {
  const { places, unresolved, loadTrip, mergeImport, setStep, startOver } = useStore();
  const [pending, setPending] = useState<Pending | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [over, setOver] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  function finish(r: Pending['r'], mode: 'add' | 'replace'): void {
    mergeImport(r.places, r.unresolved, r.stats, mode);
    setPending(null);
    const s = useStore.getState();
    setStatus({ kind: 'done', places: s.places.length, countries: new Set(s.places.map((p) => p.countryCode ?? '??')).size, noCoords: s.unresolved.length });
    timer.current = setTimeout(() => setStep('explore'), 1400);
  }

  async function handle(picked: PickedFile[]): Promise<void> {
    if (picked.length === 0) return;
    setStatus({ kind: 'busy' });
    try {
      const { readImportFiles } = await import('../services/importFile'); // parsing, borders and city lookup: only fetched for files
      const r = await readImportFiles(picked);
      if (r.kind === 'trip') {
        loadTrip(r.trip); // a Detour trip file: restores the session and opens the plan
        setStatus({ kind: 'idle' });
        return;
      }
      if (useStore.getState().places.length + useStore.getState().unresolved.length > 0) {
        setStatus({ kind: 'idle' });
        setPending({ r }); // ask: add to the current places, or replace them
        return;
      }
      finish(r, 'replace');
    } catch (e) {
      setStatus({
        kind: 'error',
        message: e instanceof ImportError ? e.message : 'Something went wrong reading those files. Please try again.',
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
            <li>
              <i>04</i>
              <span>
                For all your lists, also tick <b>Saved</b> in Takeout and drop the whole <b>.zip</b> (or the <code>Saved</code> folder).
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
              void filesFromDrop(e.dataTransfer).then(handle);
            }}
          >
            <input
              type="file"
              id="file"
              className="sr-only"
              accept=".json,.csv,.zip,application/json,application/zip,text/csv"
              multiple
              aria-label="Choose Takeout files: Saved Places.json, list CSVs, the .zip, or a Detour trip file"
              onChange={(e) => {
                void handle(filesFromInput(e.target.files));
                e.target.value = '';
              }}
            />
            <div className="big serif">Drop your Takeout</div>
            <div className="mute">
              the <code>.zip</code>, the <code>Saved</code> folder, or files: <code>Saved Places.json</code>, list <code>.csv</code>, or a saved Detour trip
            </div>
          </label>
          <label className="link" style={{ display: 'inline-block', margin: '8px 4px 0', cursor: 'pointer' }}>
            or choose a folder
            <input
              type="file"
              className="sr-only"
              aria-label="Choose a Takeout folder"
              {...({ webkitdirectory: '' } as Record<string, string>)}
              onChange={(e) => {
                void handle(filesFromInput(e.target.files));
                e.target.value = '';
              }}
            />
          </label>
          {pending && (
            <div className="note" role="alertdialog" aria-label="Add or replace">
              <b>{plural(places.length + unresolved.length, 'place', 'places')} already loaded.</b> Add these {plural(pending.r.places.length + pending.r.unresolved.length, 'place', 'places')} to them (duplicates are merged and lists combined), or replace everything?
              <div className="impacts">
                <button type="button" className="btn ghost" onClick={() => finish(pending.r, 'add')}>
                  Add to current places
                </button>
                <button type="button" className="btn ghost" onClick={() => finish(pending.r, 'replace')}>
                  Replace
                </button>
              </div>
            </div>
          )}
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
