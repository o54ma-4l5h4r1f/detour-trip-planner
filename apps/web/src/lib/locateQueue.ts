/**
 * "Find these on the map" for name-only list places, as a visible, stoppable job. Pure: the caller wires `feed` (hand ids
 * to the enricher's name search, which runs through the shared 1 request/second Nominatim queue) and `settled`.
 * Never starts by itself; nothing is fed while the consent gate is closed; at most `budget` names per run (a long list
 * continues only when the user presses Continue); pause/resume keeps the order.
 */
import { listGroup } from './lists';
import type { Place } from '@detour/shared';

export type LocateStatus = 'idle' | 'running' | 'paused' | 'blocked' | 'budget' | 'done';

export interface LocateSnapshot {
  status: LocateStatus;
  /** Names queued in this run (done + still waiting). */
  total: number;
  done: number;
  remaining: number;
  /** Rough time left in seconds at one name per `perItemMs`. */
  etaSec: number;
}

export interface LocateOptions {
  /** Hand these ids to the resolver. */
  feed(ids: string[]): void;
  /** Take back ids that were fed but not started (pause / stop). */
  cancel(ids: string[]): void;
  /** The consent gate (switch on, not forced off). */
  allowed(): boolean;
  /** Names handed over together (default 6). */
  chunk?: number;
  /** Names per run before "Continue" is needed (default 300). */
  budget?: number;
  perItemMs?: number;
}

export class LocateQueue {
  private waiting: string[] = [];
  private inflight = new Set<string>();
  private doneN = 0;
  private total = 0;
  private status: LocateStatus = 'idle';
  private spent = 0;
  private budgetLeft: number;
  private listeners = new Set<() => void>();
  private snap: LocateSnapshot;

  constructor(private o: LocateOptions) {
    this.budgetLeft = o.budget ?? 300;
    this.snap = this.compute();
  }

  private compute(): LocateSnapshot {
    const remaining = this.waiting.length + this.inflight.size;
    return { status: this.status, total: this.total, done: this.doneN, remaining, etaSec: Math.ceil((remaining * (this.o.perItemMs ?? 1100)) / 1000) };
  }
  private emit(): void {
    this.snap = this.compute();
    for (const l of this.listeners) l();
  }
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };
  getSnapshot = (): LocateSnapshot => this.snap;

  /** Start (or restart) with these ids in priority order. Ignored ids already queued are not duplicated. */
  start(order: readonly string[]): void {
    this.o.cancel([...this.inflight]);
    this.inflight.clear();
    this.waiting = [...new Set(order)];
    this.total = this.waiting.length;
    this.doneN = 0;
    this.spent = 0;
    this.budgetLeft = this.o.budget ?? 300;
    this.status = this.waiting.length > 0 ? 'running' : 'done';
    this.pump();
    this.emit();
  }

  pause(): void {
    if (this.status !== 'running' && this.status !== 'blocked') return;
    const back = [...this.inflight];
    this.o.cancel(back);
    this.waiting = [...back, ...this.waiting]; // not started yet: they go back to the front, in order
    this.inflight.clear();
    this.status = 'paused';
    this.emit();
  }

  /** Resume after pause, after the gate reopened, or (with budget exhausted) continue another budget's worth. */
  resume(): void {
    if (this.status === 'budget') this.budgetLeft = this.o.budget ?? 300;
    else if (this.status !== 'paused' && this.status !== 'blocked') return;
    this.status = this.waiting.length > 0 ? 'running' : 'done';
    this.pump();
    this.emit();
  }

  stop(): void {
    this.o.cancel([...this.inflight]);
    this.waiting = [];
    this.inflight.clear();
    this.status = 'idle';
    this.total = 0;
    this.doneN = 0;
    this.emit();
  }

  /** Ids that are no longer waiting for a position (located, rejected as unsure, or gone). */
  settled(ids: Iterable<string>): void {
    let any = false;
    for (const id of ids) {
      if (this.inflight.delete(id)) {
        this.doneN++;
        any = true;
      }
    }
    if (!any) return;
    this.pump();
    this.emit();
  }

  /** The consent gate changed. */
  gate(): void {
    if (this.status === 'running' && !this.o.allowed()) {
      this.pause();
      this.status = 'blocked';
      this.emit();
    } else if (this.status === 'blocked' && this.o.allowed()) this.resume();
  }

  private pump(): void {
    if (this.status !== 'running') return;
    if (!this.o.allowed()) {
      this.status = 'blocked';
      return;
    }
    if (this.inflight.size > 0) return;
    if (this.waiting.length === 0) {
      this.status = 'done';
      return;
    }
    if (this.budgetLeft <= 0) {
      this.status = 'budget';
      return;
    }
    const n = Math.min(this.o.chunk ?? 6, this.budgetLeft, this.waiting.length);
    const ids = this.waiting.splice(0, n);
    this.budgetLeft -= n;
    this.spent += n;
    for (const id of ids) this.inflight.add(id);
    this.o.feed(ids);
  }
}

/** "Locating 37 of 212 · about 3 min left". */
export function describeProgress(s: LocateSnapshot): string {
  const mins = Math.ceil(s.etaSec / 60);
  const left = s.etaSec < 60 ? 'under a minute' : `about ${mins} min`;
  return `Locating ${Math.min(s.done + 1, s.total)} of ${s.total} · ${left} left`;
}

/**
 * Ids to locate for the chosen lists, in the order the lists were chosen (a place on several chosen lists is queued once,
 * at its first). With no list chosen: every name-only place, in file order.
 */
export function queueOrder(unresolved: readonly Pick<Place, 'id' | 'lists'>[], chosen: readonly string[]): string[] {
  if (chosen.length === 0) return unresolved.map((p) => p.id);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of chosen) {
    for (const p of unresolved) {
      if (seen.has(p.id) || !(p.lists ?? []).some((x) => listGroup(x) === l)) continue;
      seen.add(p.id);
      out.push(p.id);
    }
  }
  return out;
}
