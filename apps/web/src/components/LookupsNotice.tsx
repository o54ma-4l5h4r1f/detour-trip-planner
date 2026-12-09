import { useStore } from '../state/store';

export const PRIVACY_URL = 'https://github.com/o54ma-4l5h4r1f/detour-trip-planner#privacy';

/** One-time notice in the Explore panel: what online lookups send, with the choice to turn them off. */
export function LookupsNotice() {
  const show = useStore((s) => !s.lookups.ack && s.lookups.on && !s.lookups.forcedOff);
  const answer = useStore((s) => s.answerLookupsNotice);
  if (!show) return null;
  return (
    <div className="note" role="note" data-testid="lookups-notice">
      To add types, opening hours and photos, Detour sends the names and coordinates of the places you select to public map
      services (OpenStreetMap, Wikipedia).{' '}
      <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
        What is sent?
      </a>{' '}
      <button type="button" className="link" onClick={() => answer(true)}>
        Turn off
      </button>{' '}
      <button type="button" className="link" onClick={() => answer(false)}>
        OK
      </button>
    </div>
  );
}
