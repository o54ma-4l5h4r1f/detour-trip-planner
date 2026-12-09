import { Component, lazy, Suspense, useEffect, useLayoutEffect, type ComponentType, type ReactNode } from 'react';
import { useStore } from '../../state/store';
import { applyFocusIntent } from '../../state/focusIntent';
import { DayDetail } from './DayDetail';
import { PlanOverview } from './PlanOverview';
import { PlanProvider } from './PlanContext';
import { clampView } from './model';

/**
 * The board lives in screens/board/BoardView.tsx (another module). `import.meta.glob` keeps it a
 * real lazy chunk when it exists and yields nothing (renders null) when it does not.
 */
const boardModules = import.meta.glob<{ default: ComponentType }>('../board/BoardView.tsx');
const loadBoard = boardModules['../board/BoardView.tsx'];
const BoardView = lazy(async () => {
  try {
    if (loadBoard) return await loadBoard();
  } catch {
    /* fall through */
  }
  return { default: () => null };
});

class Quiet extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * Real road times re-planned the days by themselves: a polite announcement and the timer that fades the visible note
 * (`TravelBanner`, at the top of the card). Nothing here takes focus.
 */
function TravelNote({ withLine }: { withLine: boolean }) {
  const n = useStore((s) => s.travelNote);
  const seen = useStore((s) => s.travelNoteSeen);
  const dismiss = useStore((s) => s.dismissTravelNote);
  const visible = withLine && n > seen;
  useEffect(() => {
    if (!visible) return undefined;
    const id = setTimeout(dismiss, 12_000);
    return () => clearTimeout(id);
  }, [visible, n, dismiss]);
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" data-testid="travel-live">
        {n > 0 ? <span key={n}>Plan updated with real road times</span> : null}
      </div>
    </>
  );
}

/** After every store-driven commit of the lists, a recorded keyboard-focus intent (see state/focusIntent) is applied. */
function FocusIntentHost() {
  useStore((s) => s);
  useLayoutEffect(() => {
    applyFocusIntent();
  });
  return null;
}

export function PlanScreen() {
  const view = useStore((s) => s.planView);
  const plan = useStore((s) => s.plan);
  const setHot = useStore((s) => s.setHot);
  useEffect(() => () => setHot(null), [setHot]);
  const v = clampView(view, plan?.days.length ?? 0);

  if (v === 'board') {
    return (
      <>
        <FocusIntentHost />
        <TravelNote withLine={false} />
        <Quiet>
          <Suspense fallback={null}>
            <BoardView />
          </Suspense>
        </Quiet>
      </>
    );
  }
  return (
    <div id="panel">
      <FocusIntentHost />
      <TravelNote withLine />
      <PlanProvider>
        {!plan ? (
          <section className="card" aria-label="Plan">
            <div className="phead">
              <h1>Planning…</h1>
            </div>
          </section>
        ) : v === 'all' ? (
          <PlanOverview />
        ) : (
          <DayDetail d={v} />
        )}
      </PlanProvider>
    </div>
  );
}
