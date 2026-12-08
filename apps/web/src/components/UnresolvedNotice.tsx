import { useState } from 'react';
import { useStore } from '../state/store';

export function UnresolvedNotice() {
  const unresolved = useStore((s) => s.unresolved);
  const [open, setOpen] = useState(false);
  if (!unresolved.length) return null;
  return (
    <div className="note">
      <b>{unresolved.length} saved by name only</b> — Google exported no coordinates, so they aren’t on the map yet.{' '}
      <button type="button" className="link" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show'}
      </button>
      {open && (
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
