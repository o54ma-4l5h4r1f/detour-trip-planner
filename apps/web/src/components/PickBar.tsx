import { useEffect } from 'react';
import { useStore } from '../state/store';
import { useIsPhone } from '../lib/phone';

/** Banner shown while a stay is being placed; the `pick` body class gives the crosshair cursor. */
export function PickBar() {
  const pick = useStore((s) => s.pick);
  const cancel = useStore((s) => s.cancelPick);
  const phone = useIsPhone();
  useEffect(() => {
    document.body.classList.toggle('pick', !!pick);
    return () => document.body.classList.remove('pick');
  }, [pick]);
  return (
    <div id="pickbar" role="status">
      {phone ? (
        <>
          <span>Tap a pin or the map to place your stay</span>
          <button type="button" onClick={cancel}>
            Cancel
          </button>
        </>
      ) : (
        <>
          Click a pin or anywhere on the map to place your stay · Esc to cancel
          {pick && pick.index !== null ? ' · or use the arrow keys, Enter to confirm' : ''}
        </>
      )}
    </div>
  );
}
