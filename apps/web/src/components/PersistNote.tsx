import { useStore } from '../state/store';

/** Shown when the trip is too large for sessionStorage: a reload would lose it. Non-blocking. */
export function PersistNote() {
  const failed = useStore((s) => s.persistFailed);
  if (!failed) return null;
  return (
    <div className="note persist-note" role="status" data-testid="persist-note">
      This trip is too large to keep after a reload — save it to a file (Trip ▾ → Save trip to file).
    </div>
  );
}
