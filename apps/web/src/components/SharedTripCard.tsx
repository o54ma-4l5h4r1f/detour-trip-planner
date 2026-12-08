import { acceptIntake, dismissIntake, useShareIntake } from '../services/shareIntake';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Import veil: confirm before a trip from a shared link replaces anything. */
export function SharedTripCard() {
  const intake = useShareIntake();
  if (!intake) return null;
  if (intake.status === 'decoding') return <div className="note ok">Reading the shared trip…</div>;
  if (intake.status === 'error') {
    return (
      <div className="note" role="alert" data-testid="share-error">
        <b>Couldn’t open that shared link.</b> {intake.message}{' '}
        <button type="button" className="link" onClick={dismissIntake}>
          Dismiss
        </button>
      </div>
    );
  }
  const { places, days, city } = intake.summary;
  return (
    <div className="note ok" role="group" aria-label="Shared trip" data-testid="share-confirm">
      <b>Open shared trip?</b>
      <div>
        {plural(places, 'place', 'places')} · {plural(days, 'day', 'days')}
        {city ? ` in ${city}` : ''}
      </div>
      <div className="mute">
        The trip travels inside the link itself. It is read in your browser and never sent to any server.
      </div>
      <div className="impacts">
        <button type="button" className="btn" onClick={acceptIntake}>
          Open trip
        </button>
        <button type="button" className="btn ghost" onClick={dismissIntake}>
          Ignore
        </button>
      </div>
    </div>
  );
}
