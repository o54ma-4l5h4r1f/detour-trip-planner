import { Component, lazy, Suspense, useEffect, type ComponentType, type ReactNode } from 'react';
import { useStore } from '../../state/store';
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

export function PlanScreen() {
  const view = useStore((s) => s.planView);
  const plan = useStore((s) => s.plan);
  const setHot = useStore((s) => s.setHot);
  useEffect(() => () => setHot(null), [setHot]);
  const v = clampView(view, plan?.days.length ?? 0);

  if (v === 'board') {
    return (
      <Quiet>
        <Suspense fallback={null}>
          <BoardView />
        </Suspense>
      </Quiet>
    );
  }
  return (
    <div id="panel">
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
