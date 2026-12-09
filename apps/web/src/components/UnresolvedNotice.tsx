import { useState } from 'react';
import { getEnricher } from '../services/enrichRuntime';
import { safeHttpUrl } from '../lib/safeUrl';
import { useStore } from '../state/store';

export function UnresolvedNotice() {
  const unresolved = useStore((s) => s.unresolved);
  const found = useStore((s) => s.places.filter((p) => p.coordsSource === 'lookup' && p.source !== 'discover').length);
  const [open, setOpen] = useState(false);
  const canLook = useStore((s) => s.lookups.on && !s.lookups.forcedOff);
  // asking to find a place by name is itself the answer to the notice (the button says what it sends)
  const ask = (ids?: string[]): void => {
    if (!useStore.getState().lookups.ack) useStore.getState().answerLookupsNotice(false);
    getEnricher().requestResolve(ids);
  };
  if (!unresolved.length && !found) return null;
  return (
    <div className="note">
      <b>{unresolved.length} saved by name only</b> — Google exported no coordinates
      {found > 0 ? (
        <>
          . <b>Found {found} of {found + unresolved.length} by name</b>, marked “found by name” in the list.
        </>
      ) : (
        ', so they aren’t on the map yet.'
      )}{' '}
      {unresolved.length > 0 && (
        <>
          <button
            type="button"
            className="link"
            disabled={!canLook}
            title={canLook ? 'Sends these names to OpenStreetMap (Nominatim) to find a position' : 'Online lookups are off (Trip menu)'}
            onClick={() => ask()}
          >
            Find these on the map
          </button>{' '}
        </>
      )}
      {unresolved.length > 0 && (
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </button>
      )}
      {open && unresolved.length > 0 && (
        <ul className="orphans">
          {unresolved.map((p) => (
            <li key={p.id}>
              <span>{p.name}</span>
              <button type="button" className="link" disabled={!canLook} onClick={() => ask([p.id])}>
                Find on map
              </button>
              {safeHttpUrl(p.mapsUrl) && (
                <a href={safeHttpUrl(p.mapsUrl)} target="_blank" rel="noopener noreferrer">
                  Open in Google Maps ↗
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
