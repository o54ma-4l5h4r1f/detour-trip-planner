import { useState } from 'react';
import { useStore } from '../state/store';

export function UnresolvedNotice() {
  const unresolved = useStore((s) => s.unresolved);
  const found = useStore((s) => s.places.filter((p) => p.coordsSource === 'lookup').length);
  const [open, setOpen] = useState(false);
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
        <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Show'}
        </button>
      )}
      {open && unresolved.length > 0 && (
        <ul className="orphans">
          {unresolved.map((p) => (
            <li key={p.id}>
              <span>{p.name}</span>
              <a href={p.mapsUrl} target="_blank" rel="noopener">
                Open in Google Maps ↗
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
