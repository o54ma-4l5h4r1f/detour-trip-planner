import { STEPS, useStore, type Step } from '../state/store';

export function PlaceholderScreen({ step }: { step: Step }) {
  const setStep = useStore((s) => s.setStep);
  const label = STEPS.find((s) => s.key === step)?.label ?? step;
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
        </div>
      </section>
    </div>
  );
}
