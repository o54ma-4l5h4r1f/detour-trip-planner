import type { DayWeather } from '../../engine';
import { useStore } from '../../state/store';
import { weatherView } from './model';
import { usePlan } from './PlanContext';

/** Weather chip of a day; renders nothing without data (never placeholder values). */
export function Wx({ w, date, className = 'wx' }: { w: DayWeather | null | undefined; date: string; className?: string }) {
  const v = weatherView(w && w.date === date ? w : null);
  if (!v) return null;
  return (
    <span className={className} title={v.title} data-testid="wx">
      <i style={{ background: v.colour }} />
      {v.text}
    </span>
  );
}

/** Keyboard/touch equivalent of dragging: choose a day or "Later". `current` -1 = already in Later. */
export function MoveSelect({
  id,
  name,
  current,
  days,
  className,
}: {
  id: string;
  name: string;
  current: number;
  days: number;
  className?: string;
}) {
  const { move } = usePlan();
  return (
    <select
      className={className}
      aria-label={`Move ${name} to…`}
      title="Move to…"
      data-ctl="move"
      value=""
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        if (e.target.value !== '') move(id, Number(e.target.value));
      }}
    >
      <option value="" disabled>
        Move to…
      </option>
      {Array.from({ length: days }, (_, d) => (
        <option key={d} value={d} disabled={d === current}>
          Day {d + 1}
        </option>
      ))}
      {current !== -1 && <option value={-1}>Later</option>}
    </select>
  );
}

/** "Plan updated with real road times": inside the card (the panel itself ignores pointer events), above the day list. */
export function TravelBanner() {
  const n = useStore((s) => s.travelNote);
  const seen = useStore((s) => s.travelNoteSeen);
  const dismiss = useStore((s) => s.dismissTravelNote);
  if (n <= seen) return null;
  return (
    <div className="note travel-banner" data-testid="travel-note">
      Plan updated with real road times.{' '}
      <button type="button" className="link" onClick={dismiss}>
        Dismiss
      </button>
    </div>
  );
}
