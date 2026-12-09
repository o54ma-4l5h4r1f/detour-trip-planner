import { useMemo, useSyncExternalStore } from 'react';
import { useStore } from '../state/store';
import { progressOf, type Progress, type RuntimeStatus } from '../services/enrich';
import { getEnricher } from '../services/enrichRuntime';
import { PRIVACY_URL } from './LookupsNotice';
import { lookupsWaiting } from '../services/lookupGate';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Said once, in the finished line: opening hours are rare in open data (a fact, not a failure). */
const hoursNote = (p: Progress): string => (p.withHours * 2 < p.matched ? ' (rarely in open data)' : '');

/** Pure: the line to show (null = nothing to say). Exported for tests. */
export function statusLine(
  p: Progress,
  rt: Pick<RuntimeStatus, 'paused' | 'failing' | 'hidden' | 'tracks'>,
): { text: string; done: number; total: number; working: boolean } | null {
  const t = rt.tracks;
  const detailsWork = p.scope > p.scopeDone;
  const nameWork = t.resolved !== 'idle';
  const cityWork = t.city !== 'idle';
  if (t.details === 'stopped' && detailsWork)
    return {
      text: `Photos and types for ${p.matched} of ${p.scope} places · opening hours for ${p.withHours}. The public data services did not answer for the rest.`,
      done: p.scopeDone,
      total: p.scope,
      working: false,
    };
  if (rt.failing && (detailsWork || nameWork || cityWork))
    return { text: 'Public data services are busy — will retry', done: 0, total: 0, working: false };
  if (rt.paused && (detailsWork || nameWork || cityWork))
    return { text: `Place lookups paused${detailsWork ? ` · ${p.scopeDone} of ${p.scope}` : ''}`, done: p.scopeDone, total: p.scope, working: false };
  if (detailsWork) return { text: 'Looking up place details…', done: p.scopeDone, total: p.scope, working: true };
  if (nameWork) return { text: 'Looking for places saved by name only…', done: p.nameFound, total: p.nameTotal, working: true };
  if (cityWork) return { text: 'Checking city names…', done: p.cityDone, total: p.cityDone + p.cityTodo, working: true };
  if (p.scope > 0 && !detailsWork)
    return {
      text:
        p.matched === 0
          ? `No confident match in public data among ${plural(p.scope, 'place', 'places')}`
          : `Photos and types for ${p.matched} of ${p.scope} places · opening hours for ${p.withHours}${hoursNote(p)}`,
      done: p.scope,
      total: p.scope,
      working: false,
    };
  return null;
}

/** Compact, non-blocking status of the background lookups (nothing is ever blocked on it). */
export function EnrichStatus() {
  const e = getEnricher();
  const rt = useSyncExternalStore(e.subscribe, e.getStatus);
  const places = useStore((s) => s.places);
  const unresolved = useStore((s) => s.unresolved);
  const enrich = useStore((s) => s.enrich);
  const countries = useStore((s) => s.countries);
  const cities = useStore((s) => s.cities);
  const p = useMemo(() => progressOf({ places, unresolved, enrich, countries, cities }), [places, unresolved, enrich, countries, cities]);
  const answer = useStore((s) => s.answerLookupsNotice);
  const waiting = useStore((s) => lookupsWaiting(s.lookups));
  if (waiting && p.scope > 0)
    return (
      <div className="enrich" data-testid="enrich-status" data-working="false">
        <div className="enrich-row ask">
          <span className="mute">Place lookups need your OK</span>
          <button type="button" className="link" onClick={() => answer(false)}>
            OK
          </button>
          <button type="button" className="link" onClick={() => answer(true)}>
            Turn off
          </button>
          <span className="mute">·</span>
          <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
            What is sent?
          </a>
        </div>
      </div>
    );
  const line = statusLine(p, rt);
  if (!line) return null;
  const pct = line.total > 0 ? Math.min(100, Math.round((line.done / line.total) * 100)) : 0;
  const text = line.working && line.total > 0 ? `${line.text} ${line.done} of ${line.total}` : line.text;
  return (
    <div className="enrich" data-testid="enrich-status" data-working={line.working}>
      <div className="enrich-row">
        <span className="mute" aria-hidden="true">{text}</span>
        {rt.failing ? (
          <button type="button" className="link" onClick={() => e.retryNow()}>
            Retry now
          </button>
        ) : rt.paused ? (
          <button type="button" className="link" onClick={() => e.resume()}>
            Resume
          </button>
        ) : line.working ? (
          <button type="button" className="link" onClick={() => e.pause()}>
            Pause
          </button>
        ) : null}
      </div>
      {(line.working || rt.paused) && line.total > 0 && (
        <div className="bar" role="progressbar" aria-label="Place lookups" aria-valuemin={0} aria-valuemax={line.total} aria-valuenow={line.done}>
          <i style={{ width: `${pct}%` }} />
        </div>
      )}
      <span className="sr-only" role="status">
        {line.text}
      </span>
    </div>
  );
}
