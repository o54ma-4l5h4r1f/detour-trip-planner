/** Wires the LocateQueue to the store and the enricher's by-name search. Never starts on its own. */
import { LocateQueue, queueOrder } from '../lib/locateQueue';
import { useStore } from '../state/store';
import { getEnricher } from './enrichRuntime';
import { resolveAllowed } from './lookupGate';

let queue: LocateQueue | null = null;

export function locateQueue(): LocateQueue {
  if (queue) return queue;
  const q = (queue = new LocateQueue({
    feed: (ids) => getEnricher().requestResolve(ids),
    cancel: (ids) => getEnricher().cancelResolve(ids),
    allowed: () => resolveAllowed(),
  }));
  const pending = new Set<string>();
  useStore.subscribe((s, prev) => {
    if (s.lookups !== prev.lookups) q.gate();
    if (s.unresolved === prev.unresolved && s.enrich === prev.enrich) return;
    // a name is settled when it left the unresolved list (located) or its name search ended without a position
    const open = new Map(s.unresolved.map((p) => [p.id, p]));
    pending.clear();
    for (const [id, p] of [...open]) if (s.enrich[id]?.resolved === 'done' || s.enrich[id]?.resolved === 'none') pending.add(p.id);
    const gone: string[] = [];
    for (const p of prev.unresolved) if (!open.has(p.id)) gone.push(p.id);
    q.settled([...gone, ...pending]);
  });
  return q;
}

/** Start locating the name-only places on the chosen lists (all when none chosen). The user's click authorises it. */
export function startLocating(chosen: readonly string[]): void {
  const s = useStore.getState();
  // names already searched without a confident hit are not searched again: use "Review" for those
  locateQueue().start(queueOrder(s.unresolved.filter((p) => s.enrich[p.id]?.resolved !== 'none' && s.enrich[p.id]?.resolved !== 'done'), chosen));
}
