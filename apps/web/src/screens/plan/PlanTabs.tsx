import { dayColour } from '../../lib/constants';
import { useStore } from '../../state/store';
import { usePlan } from './PlanContext';

/** Overview · Board · Day 1..n. Day tabs take dropped places. */
export function PlanTabs({ days }: { days: number }) {
  const view = useStore((s) => s.planView);
  const setPlanView = useStore((s) => s.setPlanView);
  const { dnd } = usePlan();
  return (
    <div className="tabs">
      <button type="button" className={`tab ${view === 'all' ? 'on' : ''}`} aria-current={view === 'all' ? 'true' : undefined} onClick={() => setPlanView('all')}>
        Overview
      </button>
      <button type="button" className="tab" data-tab="board" onClick={() => setPlanView('board')}>
        Board ⤢
      </button>
      {Array.from({ length: days }, (_, d) => (
        <button
          key={d}
          type="button"
          {...dnd.dropProps({ day: d }, `tab ${view === d ? 'on' : ''}`)}
          aria-current={view === d ? 'true' : undefined}
          aria-label={`Day ${d + 1}`}
          onClick={() => setPlanView(d)}
        >
          <i style={{ background: dayColour(d) }} />
          Day {d + 1}
        </button>
      ))}
    </div>
  );
}
