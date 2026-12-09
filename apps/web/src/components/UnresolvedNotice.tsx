import { useState } from 'react';
import { getEnricher } from '../services/enrichRuntime';
import { safeHttpUrl } from '../lib/safeUrl';
import { useResolveAllowed } from '../services/lookupGate';
import { useStore } from '../state/store';
import { ListBadges } from './ListsFilter';
import { LocatePanel, ReviewPlace } from './LocatePanel';

export function UnresolvedNotice() {
  const unresolved = useStore((s) => s.unresolved);
  const found = useStore((s) => s.places.filter((p) => p.coordsSource === 'lookup' && p.source !== 'discover').length);
  const [open, setOpen] = useState(false);
  const canLook = useResolveAllowed();
  const forced = useStore((s) => s.lookups.forcedOff);
  // the click authorises only the Nominatim name searches it asks for: the lookup notice stays as it is
  const ask = (ids?: string[]): void => getEnricher().requestResolve(ids);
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
      {unresolved.length > 0 && !canLook && (
        <span className="mute" data-testid="resolve-off">
          {forced ? 'Online lookups are turned off by the link (?enrich=off). ' : 'Online lookups are turned off: switch them on in the Trip menu to find these. '}
        </span>
      )}
      {unresolved.length > 0 && (
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </button>
      )}
      <LocatePanel />
      {open && unresolved.length > 0 && (
        <ul className="orphans">
          {unresolved.map((p) => (
            <li key={p.id}>
              <span dir="auto">{p.name}</span>
              <button type="button" className="link" disabled={!canLook} onClick={() => ask([p.id])}>
                Find on map
              </button>
              <ReviewPlace place={p} />
              {p.lists && p.lists.length > 0 && <ListBadges place={p} />}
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
