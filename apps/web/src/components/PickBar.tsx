import { useEffect } from 'react';
import { useStore } from '../state/store';

/** Banner shown while a stay is being placed; the `pick` body class gives the crosshair cursor. */
export function PickBar() {
  const pick = useStore((s) => s.pick);
  useEffect(() => {
    document.body.classList.toggle('pick', !!pick);
    return () => document.body.classList.remove('pick');
  }, [pick]);
  return (
    <div id="pickbar" role="status">
      Click a pin or anywhere on the map to place your stay · Esc to cancel
      {pick && pick.index !== null ? ' · or use the arrow keys, Enter to confirm' : ''}
    </div>
  );
}
