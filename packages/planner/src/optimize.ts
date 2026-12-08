import type { DayAssignment, Pace, PlanInput, PlanResult, ScheduleInput } from '@detour/shared';
import { buildCtx } from './context';
import type { Ctx } from './context';
import { buildResult, normalise } from './schedule';
import { newSimOut, simulate } from './simulate';
import type { SimOut } from './simulate';

/** Minutes kept free before backBy, per pace. */
export const PACE_SLACK: Record<Pace, number> = { relaxed: 60, balanced: 15, packed: 0 };
/** Weight of the quadratic day-length term that spreads places over days. */
const BALANCE = 0.3;
/** Cap on regret so a place with a single feasible day does not dominate everything. */
const REGRET_CAP = 120;
const EPS = 1e-6;
const MAX_IMPROVE_ROUNDS = 4;
const MAX_PASSES = 6;

type EvalFn = (buf: Int32Array, len: number) => number;

/**
 * Improve the order of one open path (fixed start/end stay) with 2-opt and or-opt
 * (segments of 1–3), first-improvement, evaluated with the full day simulation.
 */
export function improveOrder(seq: number[], evalFn: EvalFn, buf: Int32Array): number[] {
  const n = seq.length;
  let cur = seq.slice();
  if (n < 2) return cur;
  for (let i = 0; i < n; i++) buf[i] = cur[i]!;
  let curS = evalFn(buf, n);
  for (let iter = 0; iter < 200; iter++) {
    let improved = false;
    // 2-opt: reverse cur[i..j]
    for (let i = 0; i < n - 1 && !improved; i++) {
      for (let j = i + 1; j < n && !improved; j++) {
        let w = 0;
        for (let x = 0; x < i; x++) buf[w++] = cur[x]!;
        for (let x = j; x >= i; x--) buf[w++] = cur[x]!;
        for (let x = j + 1; x < n; x++) buf[w++] = cur[x]!;
        const sc = evalFn(buf, n);
        if (sc < curS - EPS) {
          cur = Array.from(buf.subarray(0, n));
          curS = sc;
          improved = true;
        }
      }
    }
    if (improved) continue;
    // or-opt: move segment cur[i..i+L) to position k of the remainder
    for (let L = 1; L <= 3 && L < n && !improved; L++) {
      for (let i = 0; i + L <= n && !improved; i++) {
        for (let k = 0; k <= n - L && !improved; k++) {
          if (k === i) continue;
          let w = 0;
          let r = 0; // index into the remainder (cur without the segment)
          let ins = false;
          for (let x = 0; x < n; x++) {
            if (x >= i && x < i + L) continue;
            if (!ins && r === k) {
              for (let y = 0; y < L; y++) buf[w++] = cur[i + y]!;
              ins = true;
            }
            buf[w++] = cur[x]!;
            r++;
          }
          if (!ins) for (let y = 0; y < L; y++) buf[w++] = cur[i + y]!;
          const sc = evalFn(buf, n);
          if (sc < curS - EPS) {
            cur = Array.from(buf.subarray(0, n));
            curS = sc;
            improved = true;
          }
        }
      }
    }
    if (!improved) break;
  }
  return cur;
}

class Planner {
  readonly ctx: Ctx;
  readonly D: number;
  readonly limit: number;
  readonly W: number;
  readonly budget: number | null;
  readonly out: SimOut = newSimOut();
  readonly buf: Int32Array;
  readonly seqs: number[][] = [];
  readonly locked: boolean[] = [];
  readonly free: number[] = [];
  score: Float64Array;
  cost: Float64Array;
  totalCost = 0;
  /** 1 when the place sits in some day. */
  readonly placed: Uint8Array;
  // results of the last bestInsert / evalSeq
  lastCost = 0;
  biPos = -1;
  biCost = 0;

  constructor(ctx: Ctx, input: PlanInput) {
    this.ctx = ctx;
    this.D = ctx.days;
    const s = input.settings;
    this.limit = ctx.backBy - (PACE_SLACK[s.pace] ?? 0);
    this.W = Math.max(60, this.limit - ctx.leave);
    this.budget = ctx.budget;
    this.buf = new Int32Array(ctx.P + 4);
    this.score = new Float64Array(this.D);
    this.cost = new Float64Array(this.D);
    this.placed = new Uint8Array(ctx.P);
  }

  /** Objective of one day, Infinity when infeasible for `plan`. Sets lastCost. */
  evalSeq(d: number, seq: ArrayLike<number>, len: number): number {
    const o = this.out;
    simulate(this.ctx, d, seq, len, o);
    this.lastCost = o.cost;
    if (o.bad > 0 || !(o.back <= this.limit)) return Number.POSITIVE_INFINITY;
    const used = o.back - this.ctx.leave;
    return o.travelMin + o.penalty + (BALANCE * used * used) / this.W;
  }

  budgetOk(oldCost: number, newCost: number): boolean {
    if (this.budget === null || newCost <= oldCost + EPS) return true;
    return this.totalCost - oldCost + newCost <= this.budget + EPS;
  }

  /** Best feasible position for p in `base` (a day's sequence). Returns score; sets biPos/biCost. */
  bestInsert(d: number, base: number[], p: number): number {
    const n = base.length;
    const buf = this.buf;
    let best = Number.POSITIVE_INFINITY;
    this.biPos = -1;
    for (let pos = 0; pos <= n; pos++) {
      let w = 0;
      for (let x = 0; x < pos; x++) buf[w++] = base[x]!;
      buf[w++] = p;
      for (let x = pos; x < n; x++) buf[w++] = base[x]!;
      const sc = this.evalSeq(d, buf, n + 1);
      if (sc < best - EPS) {
        best = sc;
        this.biPos = pos;
        this.biCost = this.lastCost;
      }
    }
    return best;
  }

  setDay(d: number, seq: number[]): void {
    this.seqs[d] = seq;
    const sc = this.evalSeq(d, seq, seq.length);
    // A locked day may contain a pair the matrix cannot route; keep the budget arithmetic finite.
    const c = Number.isFinite(this.lastCost) ? this.lastCost : 0;
    this.totalCost += c - this.cost[d]!;
    this.score[d] = sc;
    this.cost[d] = c;
  }

  insertAt(d: number, p: number, pos: number): void {
    const seq = this.seqs[d]!.slice();
    seq.splice(pos, 0, p);
    this.placed[p] = 1;
    this.setDay(d, seq);
  }

  /** Seed with an unlocked previous assignment (hint), keeping its order when feasible. */
  seedHint(d: number, p: number): void {
    const seq = this.seqs[d]!;
    const must = this.ctx.must[p] === 1;
    for (let i = 0; i < seq.length; i++) this.buf[i] = seq[i]!;
    this.buf[seq.length] = p;
    const sc = this.evalSeq(d, this.buf, seq.length + 1);
    if (Number.isFinite(sc) && (must || this.budgetOk(this.cost[d]!, this.lastCost))) {
      this.insertAt(d, p, seq.length);
      return;
    }
    const bi = this.bestInsert(d, seq, p);
    if (Number.isFinite(bi) && (must || this.budgetOk(this.cost[d]!, this.biCost))) {
      this.insertAt(d, p, this.biPos);
    }
  }

  /** Regret-2 cheapest insertion of `cands` across free days. */
  insertMany(cands: number[], ignoreBudget: boolean): void {
    const C = cands.length;
    const D = this.D;
    if (C === 0) return;
    const cScore = new Float64Array(C * D).fill(Number.POSITIVE_INFINITY);
    const cPos = new Int32Array(C * D);
    const cCost = new Float64Array(C * D);
    const valid = new Uint8Array(D);
    const done = new Uint8Array(C);
    for (let ci = 0; ci < C; ci++) if (this.placed[cands[ci]!]) done[ci] = 1;
    for (;;) {
      for (const d of this.free) {
        if (valid[d]) continue;
        valid[d] = 1;
        const seq = this.seqs[d]!;
        for (let ci = 0; ci < C; ci++) {
          if (done[ci]) continue;
          const k = ci * D + d;
          cScore[k] = this.bestInsert(d, seq, cands[ci]!);
          cPos[k] = this.biPos;
          cCost[k] = this.biCost;
        }
      }
      let pick = -1;
      let pickDay = -1;
      let pickKey = Number.NEGATIVE_INFINITY;
      for (let ci = 0; ci < C; ci++) {
        if (done[ci]) continue;
        let b1 = Number.POSITIVE_INFINITY;
        let b2 = Number.POSITIVE_INFINITY;
        let bd = -1;
        for (const d of this.free) {
          const k = ci * D + d;
          const sc = cScore[k]!;
          if (!Number.isFinite(sc)) continue;
          if (!ignoreBudget && !this.budgetOk(this.cost[d]!, cCost[k]!)) continue;
          const delta = sc - this.score[d]!;
          if (delta < b1 - EPS) {
            b2 = b1;
            b1 = delta;
            bd = d;
          } else if (delta < b2) b2 = delta;
        }
        if (bd < 0) continue;
        const regret = Math.min(REGRET_CAP, b2 - b1);
        const key = regret - b1;
        if (key > pickKey + EPS) {
          pickKey = key;
          pick = ci;
          pickDay = bd;
        }
      }
      if (pick < 0) return;
      done[pick] = 1;
      this.insertAt(pickDay, cands[pick]!, cPos[pick * D + pickDay]!);
      valid[pickDay] = 0;
    }
  }

  optimizeDay(d: number): void {
    const seq = this.seqs[d]!;
    if (seq.length < 2) return;
    const curCost = this.cost[d]!;
    const evalFn: EvalFn = (buf, len) => {
      const sc = this.evalSeq(d, buf, len);
      return this.budgetOk(curCost, this.lastCost) ? sc : Number.POSITIVE_INFINITY;
    };
    const next = improveOrder(seq, evalFn, this.buf);
    if (next.some((p, i) => p !== seq[i])) this.setDay(d, next);
  }

  /** Move one stop to another day if it lowers the objective. */
  relocatePass(): boolean {
    let any = false;
    for (const a of this.free) {
      for (let i = 0; i < this.seqs[a]!.length; i++) {
        const seqA = this.seqs[a]!;
        const p = seqA[i]!;
        const rem = seqA.slice(0, i).concat(seqA.slice(i + 1));
        const remScore = this.evalSeq(a, rem, rem.length);
        if (!Number.isFinite(remScore)) continue;
        const remCost = this.lastCost;
        let bestGain = EPS;
        let bestB = -1;
        let bestPos = -1;
        for (const b of this.free) {
          if (b === a) continue;
          const sb = this.bestInsert(b, this.seqs[b]!, p);
          if (!Number.isFinite(sb)) continue;
          if (!this.budgetOk(this.cost[a]! + this.cost[b]!, remCost + this.biCost)) continue;
          const gain = this.score[a]! + this.score[b]! - remScore - sb;
          if (gain > bestGain) {
            bestGain = gain;
            bestB = b;
            bestPos = this.biPos;
          }
        }
        if (bestB >= 0) {
          this.setDay(a, rem);
          this.insertAt(bestB, p, bestPos);
          i--;
          any = true;
        }
      }
    }
    return any;
  }

  /** Exchange two stops of different days (each re-inserted at its best position). */
  swapPass(): boolean {
    let any = false;
    const F = this.free;
    for (let x = 0; x < F.length; x++) {
      const a = F[x]!;
      for (let y = x + 1; y < F.length; y++) {
        const b = F[y]!;
        for (let i = 0; i < this.seqs[a]!.length; i++) {
          for (let j = 0; j < this.seqs[b]!.length; j++) {
            const A = this.seqs[a]!;
            const B = this.seqs[b]!;
            const p = A[i]!;
            const q = B[j]!;
            const remA = A.slice(0, i).concat(A.slice(i + 1));
            const sa = this.bestInsert(a, remA, q);
            if (!Number.isFinite(sa)) continue;
            const posA = this.biPos;
            const costA = this.biCost;
            const remB = B.slice(0, j).concat(B.slice(j + 1));
            const sb = this.bestInsert(b, remB, p);
            if (!Number.isFinite(sb)) continue;
            const gain = this.score[a]! + this.score[b]! - sa - sb;
            if (gain <= EPS) continue;
            if (!this.budgetOk(this.cost[a]! + this.cost[b]!, costA + this.biCost)) continue;
            remA.splice(posA, 0, q);
            remB.splice(this.biPos, 0, p);
            this.setDay(a, remA);
            this.setDay(b, remB);
            any = true;
          }
        }
      }
    }
    return any;
  }

  /**
   * Must-sees have priority for space: an unplaced must-see may evict one non-must-see
   * (the eviction with the best resulting day score wins). Returns the evicted places.
   */
  ejectForMustSees(musts: number[]): number[] {
    const evicted: number[] = [];
    for (const m of musts) {
      if (this.placed[m]) continue;
      let best = Number.POSITIVE_INFINITY;
      let bestD = -1;
      let bestI = -1;
      let bestPos = -1;
      for (const d of this.free) {
        const seq = this.seqs[d]!;
        for (let i = 0; i < seq.length; i++) {
          if (this.ctx.must[seq[i]!]) continue;
          const rem = seq.slice(0, i).concat(seq.slice(i + 1));
          const sc = this.bestInsert(d, rem, m);
          if (sc - this.score[d]! < best - EPS) {
            best = sc - this.score[d]!;
            bestD = d;
            bestI = i;
            bestPos = this.biPos;
          }
        }
      }
      if (bestD < 0) continue;
      const seq = this.seqs[bestD]!;
      const q = seq[bestI]!;
      const rem = seq.slice(0, bestI).concat(seq.slice(bestI + 1));
      rem.splice(bestPos, 0, m);
      this.placed[q] = 0;
      this.placed[m] = 1;
      this.setDay(bestD, rem);
      evicted.push(q);
    }
    return evicted;
  }

  /** Drop the non-must-see stops that save the most money until within budget. */
  trimToBudget(): void {
    if (this.budget === null) return;
    while (this.totalCost > this.budget + EPS) {
      let best = -1;
      let bestD = -1;
      let bestSave = EPS;
      for (const d of this.free) {
        const seq = this.seqs[d]!;
        for (let i = 0; i < seq.length; i++) {
          if (this.ctx.must[seq[i]!]) continue;
          const rem = seq.slice(0, i).concat(seq.slice(i + 1));
          if (!Number.isFinite(this.evalSeq(d, rem, rem.length))) continue;
          const save = this.cost[d]! - this.lastCost;
          if (save > bestSave + EPS) {
            bestSave = save;
            best = i;
            bestD = d;
          }
        }
      }
      if (bestD < 0) return;
      const seq = this.seqs[bestD]!;
      const p = seq[best]!;
      this.placed[p] = 0;
      this.setDay(
        bestD,
        seq.filter((_, k) => k !== best),
      );
      this.optimizeDay(bestD);
    }
  }
}

/** Full optimiser: decide assignments, then time them with `schedule`'s logic. */
export function plan(input: PlanInput): PlanResult {
  const ctx = buildCtx(input, false);
  const D = ctx.days;
  const P = ctx.P;
  const prev = input.previous ?? [];
  const pl = new Planner(ctx, input);
  const held = new Uint8Array(P);
  for (const id of input.hold ?? []) {
    const p = ctx.placeIdx.get(id);
    if (p !== undefined) held[p] = 1;
  }

  for (let d = 0; d < D; d++) {
    pl.seqs.push([]);
    pl.locked.push(prev[d]?.locked === true);
  }
  const hasStays = D > 0 && ctx.dayStart[0]! >= 0;
  if (hasStays) {
    // Locked days: verbatim, their places are taken out of the pool.
    for (let d = 0; d < D; d++) {
      if (!pl.locked[d]) continue;
      const seq: number[] = [];
      for (const id of prev[d]!.placeIds) {
        const p = ctx.placeIdx.get(id);
        if (p === undefined || pl.placed[p] || !ctx.reachable[p]) continue;
        pl.placed[p] = 1;
        seq.push(p);
      }
      pl.seqs[d] = seq;
    }
    for (let d = 0; d < D; d++) {
      if (!pl.locked[d]) pl.free.push(d);
      pl.setDay(d, pl.seqs[d]!);
    }

    const isCand = (p: number): boolean => !pl.placed[p] && !held[p] && ctx.reachable[p] === 1;
    const hinted: { d: number; p: number }[] = [];
    const hintSeen = new Uint8Array(P);
    for (let d = 0; d < Math.min(D, prev.length); d++) {
      if (pl.locked[d]) continue;
      for (const id of prev[d]!.placeIds) {
        const p = ctx.placeIdx.get(id);
        if (p === undefined || hintSeen[p] || !isCand(p)) continue;
        hintSeen[p] = 1;
        hinted.push({ d, p });
      }
    }
    const all: number[] = [];
    for (let p = 0; p < P; p++) if (isCand(p)) all.push(p);
    const musts = all.filter((p) => ctx.must[p]);
    const others = all.filter((p) => !ctx.must[p]);

    // 1. must-sees (hinted ones on their previous day first), 2. the rest.
    for (const h of hinted) if (ctx.must[h.p]) pl.seedHint(h.d, h.p);
    pl.insertMany(musts, true);
    for (const h of hinted) if (!ctx.must[h.p] && !pl.placed[h.p]) pl.seedHint(h.d, h.p);
    pl.insertMany(others, false);

    for (let round = 0; round < MAX_IMPROVE_ROUNDS; round++) {
      for (const d of pl.free) pl.optimizeDay(d);
      for (let pass = 0; pass < MAX_PASSES; pass++) {
        const moved = pl.relocatePass();
        const swapped = pl.swapPass();
        if (!moved && !swapped) break;
      }
      for (const d of pl.free) pl.optimizeDay(d);
      const before = pl.placed.reduce((s, x) => s + x, 0);
      pl.insertMany(
        musts.filter((p) => !pl.placed[p]),
        true,
      );
      pl.insertMany(
        others.filter((p) => !pl.placed[p]),
        false,
      );
      if (pl.placed.reduce((s, x) => s + x, 0) === before) break;
    }
    const evicted = pl.ejectForMustSees(musts);
    if (evicted.length) {
      pl.insertMany(evicted, false);
      for (const d of pl.free) pl.optimizeDay(d);
    }
    pl.trimToBudget();
  }

  const leftover: string[] = [];
  for (let p = 0; p < P; p++) if (!pl.placed[p]) leftover.push(ctx.places[p]!.id);
  const assignments: DayAssignment[] = pl.seqs.map((seq, d) => ({
    placeIds: seq.map((p) => ctx.places[p]!.id),
    locked: pl.locked[d]!,
  }));
  // Time with the schedule context (identical for every leg the optimiser could use).
  const sctx = buildCtx(input, true);
  return buildResult(sctx, normalise(sctx, assignments, leftover));
}

/**
 * Reorder one day for the shortest path from its start stay through its stops to its end stay,
 * taking opening hours and meals into account. Other days are returned untouched.
 */
export function tidyDay(
  dayIndex: number,
  assignments: DayAssignment[],
  input: ScheduleInput,
): DayAssignment[] {
  const result = assignments.slice();
  const ctx = buildCtx(input, true);
  const a = assignments[dayIndex];
  if (!a || dayIndex < 0 || dayIndex >= ctx.days || ctx.dayStart[dayIndex]! < 0) return result;
  const seq: number[] = [];
  const rest: string[] = [];
  const seen = new Set<string>();
  for (const id of a.placeIds) {
    const p = ctx.placeIdx.get(id);
    if (p !== undefined && ctx.reachable[p] && !seen.has(id)) {
      seen.add(id);
      seq.push(p);
    } else rest.push(id);
  }
  const out = newSimOut();
  const evalFn: EvalFn = (buf, len) => {
    simulate(ctx, dayIndex, buf, len, out);
    const late = Math.max(0, out.back - ctx.backBy);
    return out.travelMin + out.penalty + 2 * late;
  };
  const buf = new Int32Array(seq.length + 1);
  let best = seq;
  if (seq.length <= 7) {
    best = bruteForce(seq, evalFn, buf);
  } else {
    let bestS = Number.POSITIVE_INFINITY;
    for (const start of [seq, cheapestInsertion(seq, evalFn, buf)]) {
      const cand = improveOrder(start, evalFn, buf);
      cand.forEach((p, i) => (buf[i] = p));
      const sc = evalFn(buf, cand.length);
      if (sc < bestS - EPS) {
        bestS = sc;
        best = cand;
      }
    }
  }
  result[dayIndex] = { ...a, placeIds: [...best.map((p) => ctx.places[p]!.id), ...rest] };
  return result;
}

function cheapestInsertion(seq: number[], evalFn: EvalFn, buf: Int32Array): number[] {
  const cur: number[] = [];
  const pending = seq.slice();
  while (pending.length) {
    let bestS = Number.POSITIVE_INFINITY;
    let bi = 0;
    let bp = 0;
    pending.forEach((p, i) => {
      for (let pos = 0; pos <= cur.length; pos++) {
        let w = 0;
        for (let x = 0; x < pos; x++) buf[w++] = cur[x]!;
        buf[w++] = p;
        for (let x = pos; x < cur.length; x++) buf[w++] = cur[x]!;
        const sc = evalFn(buf, cur.length + 1);
        if (sc < bestS - EPS) {
          bestS = sc;
          bi = i;
          bp = pos;
        }
      }
    });
    cur.splice(bp, 0, pending[bi]!);
    pending.splice(bi, 1);
  }
  return cur;
}

/** Exhaustive search (Heap's algorithm); keeps the original order on ties. */
function bruteForce(seq: number[], evalFn: EvalFn, buf: Int32Array): number[] {
  const n = seq.length;
  const arr = seq.slice();
  arr.forEach((p, i) => (buf[i] = p));
  let bestS = evalFn(buf, n);
  let best = seq.slice();
  const c = new Array<number>(n).fill(0);
  let i = 0;
  while (i < n) {
    if (c[i]! < i) {
      const j = i % 2 === 0 ? 0 : c[i]!;
      const tmp = arr[j]!;
      arr[j] = arr[i]!;
      arr[i] = tmp;
      arr.forEach((p, k) => (buf[k] = p));
      const sc = evalFn(buf, n);
      if (sc < bestS - EPS) {
        bestS = sc;
        best = arr.slice();
      }
      c[i]!++;
      i = 0;
    } else {
      c[i] = 0;
      i++;
    }
  }
  return best;
}
