import { dayColour, dayInk } from '../lib/constants';
import { STEPS, useStore, type Step } from '../state/store';
import { selectDayViews } from '../state/tripSelectors';

/** Stand-in for the Plan screen: every day's stops with times, so the pipeline is visible end to end. */
function PlanList() {
  const days = useStore(selectDayViews);
  const left = useStore((s) => s.plan?.leftover.length ?? 0);
  const lookup = useStore((s) => s.places);
  const setStep = useStore((s) => s.setStep);
  const replan = useStore((s) => s.replanNow);
  const name = (id: string): string => lookup.find((p) => p.id === id)?.name ?? id;
  return (
    <>
      <div className="pbody">
        {days.map((d) => (
          <div className="day" key={d.index} data-testid="plan-day">
            <div className="dh">
              <span className="dn" style={{ background: dayColour(d.index), color: dayInk(d.index) }}>
                {d.index + 1}
              </span>
              <span>
                <div className="dt">{d.dateLabel}</div>
                <div className="dm">
                  <span>{d.stops} stops</span>
                  {d.walkText && <span>{d.walkText} walk</span>}
                  {d.driveText && <span>{d.driveText} drive</span>}
                </div>
              </span>
              <span className="times">
                {d.leaveText}
                <br />
                {d.backText}
              </span>
            </div>
            <div className="sl">
              {d.items
                .filter((it) => it.kind === 'stop')
                .map((it) => (
                  <div className="sr" key={it.placeId}>
                    <i>{it.index + 1}</i>
                    <b className="ic2" />
                    <span dir="auto">{name(it.placeId)}</span>
                    <em style={{ color: 'var(--mute)' }}>{it.arriveText}</em>
                  </div>
                ))}
            </div>
          </div>
        ))}
        <div className="mute" style={{ fontSize: 12, marginTop: 10 }}>
          {left} place{left === 1 ? '' : 's'} didn’t fit.
        </div>
      </div>
      <div className="pfoot">
        <button type="button" className="btn ghost" onClick={() => setStep('setup')}>
          ← Adjust setup
        </button>
        <button type="button" className="btn" onClick={replan}>
          Re-plan automatically
        </button>
      </div>
    </>
  );
}

export function PlaceholderScreen({ step }: { step: Step }) {
  const setStep = useStore((s) => s.setStep);
  const label = STEPS.find((s) => s.key === step)?.label ?? step;
  if (step === 'plan') {
    return (
      <div id="panel">
        <section className="card" aria-label="Plan">
          <div className="phead">
            <h1>Plan</h1>
            <p>Placeholder list of the planned days.</p>
          </div>
          <PlanList />
        </section>
      </div>
    );
  }
  return (
    <div id="panel">
      <section className="card" aria-label={label}>
        <div className="phead">
          <h1>{label}</h1>
          <p>This step is coming soon.</p>
        </div>
        <div className="pfoot">
          <button type="button" className="btn ghost" onClick={() => setStep('explore')}>
            ← Back to Explore
          </button>
          {step === 'discover' && (
            <button type="button" className="btn" onClick={() => setStep('setup')}>
              Continue to trip setup →
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
