import { useMemo, useState, useSyncExternalStore } from 'react';
import { biasCountries } from '../lib/enrichMerge';
import { describeProgress } from '../lib/locateQueue';
import { listCounts, listGlyph } from '../lib/lists';
import { locateQueue, startLocating } from '../services/locateController';
import { useResolveAllowed } from '../services/lookupGate';
import { getKeyless } from '../services/places';
import { useStore } from '../state/store';
import type { Place, PlaceDetails } from '@detour/shared';

/**
 * Locate list places that came without coordinates: pick WHICH lists, see honest progress, pause / resume / stop.
 * Never starts by itself. Each name is searched in Nominatim (1 request/second), first in the user's own countries.
 */
export function LocatePanel() {
  const unresolved = useStore((s) => s.unresolved);
  const canLook = useResolveAllowed();
  const q = locateQueue();
  const snap = useSyncExternalStore(q.subscribe, q.getSnapshot);
  const counts = useMemo(() => listCounts(unresolved), [unresolved]);
  const [chosen, setChosen] = useState<string[]>([]);
  if (unresolved.length === 0 && snap.status === 'idle') return null;
  const toggle = (n: string): void => setChosen((c) => (c.includes(n) ? c.filter((x) => x !== n) : [...c, n]));
  const active = snap.status === 'running' || snap.status === 'paused' || snap.status === 'blocked' || snap.status === 'budget';
  return (
    <div className="lpanel" data-testid="locate-panel">
      {counts.length > 0 && !active && (
        <fieldset style={{ border: 0, padding: 0, margin: '8px 0 0' }}>
          <legend className="mute" style={{ fontSize: 12 }}>
            Choose lists to locate (none chosen = all {unresolved.length})
          </legend>
          {counts.map((c) => (
            <label className="lrow" key={c.name}>
              <input type="checkbox" checked={chosen.includes(c.name)} onChange={() => toggle(c.name)} />
              <span aria-hidden="true">{listGlyph(c.name)}</span>
              <bdi dir="auto">{c.name}</bdi>
              <span className="mono mute">{c.count}</span>
            </label>
          ))}
        </fieldset>
      )}
      {!active && unresolved.length > 0 && (
        <button type="button" className="link" disabled={!canLook} onClick={() => startLocating(chosen)} title="Sends these names to OpenStreetMap (Nominatim), about one per second">
          Find {chosen.length > 0 ? 'the chosen lists' : 'these'} on the map
        </button>
      )}
      {active && (
        <div role="status" aria-live="polite">
          <progress max={Math.max(1, snap.total)} value={snap.done} aria-label="Locating places" />
          <div>
            {snap.status === 'running' && describeProgress(snap)}
            {snap.status === 'paused' && `Paused · ${snap.done} of ${snap.total} done`}
            {snap.status === 'blocked' && 'Waiting: online lookups are off (Trip menu).'}
            {snap.status === 'budget' && `Stopped after ${snap.done} names to be polite to the service · ${snap.remaining} left`}
          </div>
          {snap.status === 'running' && (
            <button type="button" className="link" onClick={() => q.pause()}>
              Pause
            </button>
          )}
          {(snap.status === 'paused' || snap.status === 'blocked' || snap.status === 'budget') && (
            <button type="button" className="link" onClick={() => q.resume()}>
              {snap.status === 'budget' ? 'Continue' : 'Resume'}
            </button>
          )}{' '}
          <button type="button" className="link" onClick={() => q.stop()}>
            Stop
          </button>
        </div>
      )}
      {snap.status === 'done' && snap.total > 0 && (
        <div className="mute" role="status">
          Done: {snap.done} names searched. Names without a confident match stay in the list: use Review to pick one yourself.
        </div>
      )}
    </div>
  );
}

/** "Review": the top few candidates for a name-only place; the user's pick locates it. */
export function ReviewPlace({ place }: { place: Place }) {
  const canLook = useResolveAllowed();
  const [cands, setCands] = useState<PlaceDetails[] | null>(null);
  const [busy, setBusy] = useState(false);
  const apply = useStore((s) => s.applyEnrichment);
  const load = async (): Promise<void> => {
    setBusy(true);
    try {
      const prov = getKeyless() as { nameCandidates?: (r: { name: string; bias?: { countryCodes: string[] } }, n?: number) => Promise<PlaceDetails[]> };
      const cc = biasCountries(useStore.getState().places);
      setCands((await prov.nameCandidates?.({ name: place.name, ...(cc.length > 0 ? { bias: { countryCodes: cc } } : {}) }, 5)) ?? []);
    } catch {
      setCands([]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" className="link" disabled={!canLook || busy} onClick={() => void load()}>
        Review
      </button>
      {cands && (
        <ul className="cands" aria-label={`Candidates for ${place.name}`}>
          {cands.length === 0 && <li className="mute">No candidates found.</li>}
          {cands.map((c) => (
            <li key={c.placeId}>
              <span dir="auto">
                {c.name} <span className="mute">{c.address.split(',').slice(0, 3).join(',')}</span>
              </span>
              <button type="button" className="link" onClick={() => apply({ resolved: [{ id: place.id, d: { ...c, matchConfidence: 1 } }] })}>
                Use this
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
