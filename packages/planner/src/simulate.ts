import type { Leg, MealBreak, Stop, StopWarning } from '@detour/shared';
import type { Ctx } from './context';

export interface MealWindow {
  kind: 'lunch' | 'dinner';
  /** Window start / end, minutes from midnight. */
  start: number;
  end: number;
  dur: number;
}

export const LUNCH: MealWindow = { kind: 'lunch', start: 750, end: 840, dur: 60 };
export const DINNER: MealWindow = { kind: 'dinner', start: 1140, end: 1230, dur: 75 };
const MEALS: readonly MealWindow[] = [LUNCH, DINNER];
/** A meal may start this many minutes before its window opens, or after it closes. */
const MEAL_EARLY = 60;
const MEAL_LATE = 60;

export interface SimOut {
  back: number;
  travelMin: number;
  cost: number;
  /** Soft penalty (minutes-equivalent) for waiting and truncated visits. */
  penalty: number;
  /** Count of hard violations for the optimiser: closed, closed-today, visit cut by more than half. */
  bad: number;
}

export interface Recorder {
  stops: Stop[];
  meals: MealBreak[];
  legBack: Leg | null;
}

export const newSimOut = (): SimOut => ({ back: 0, travelMin: 0, cost: 0, penalty: 0, bad: 0 });

// Result of `visit` (module scratch, avoids allocation in hot loops).
let vStart = 0;
let vDepart = 0;
let vWait = 0;
let vOpensAt = 0;
let vLost = 0;
let vClosesAt = 0;
/** 0 = ok, 1 = closed (after last closing), 2 = closed today. */
let vClosed = 0;

function visit(ctx: Ctx, d: number, p: number, arrive: number): void {
  const dw = ctx.dwell[p]!;
  const h = ctx.hours[d * ctx.P + p];
  vWait = 0;
  vLost = 0;
  vClosed = 0;
  vStart = arrive;
  vDepart = arrive + dw;
  if (!h) return;
  const ivs = h.ivs;
  for (let i = 0; i < ivs.length; i++) {
    const iv = ivs[i]!;
    if (iv.close > arrive) {
      if (iv.open > arrive) {
        vWait = iv.open - arrive;
        vOpensAt = iv.open;
        vStart = iv.open;
      }
      vDepart = vStart + dw;
      if (vDepart > iv.close) {
        vLost = vDepart - iv.close;
        vClosesAt = iv.close;
        vDepart = iv.close;
      }
      return;
    }
  }
  vClosed = h.closedToday ? 2 : 1;
}

/** 1 = take meal M now (before stop k), 0 = not now, -1 = give up on M. */
function mealDecision(
  ctx: Ctx,
  d: number,
  seq: ArrayLike<number>,
  len: number,
  k: number,
  prev: number,
  t: number,
  M: MealWindow,
): number {
  if (t >= M.end + MEAL_LATE) return -1;
  if (t < M.start - MEAL_EARLY) return 0;
  const N = ctx.N;
  if (t < M.start) {
    const p = seq[k]!;
    visit(ctx, d, p, t + ctx.legMin[prev * N + p]!);
    if (vDepart <= M.end) return 0;
  }
  // A food stop that will fall in the window counts as the meal.
  let tt = t;
  let pv = prev;
  for (let j = k; j < len; j++) {
    const q = seq[j]!;
    visit(ctx, d, q, tt + ctx.legMin[pv * N + q]!);
    if (vStart >= M.end) break;
    if (ctx.food[q] && vDepart > M.start) return 0;
    tt = vDepart;
    pv = q;
  }
  return 1;
}

/** `d` = the trip day the leg belongs to (its tariff prices a driven leg). */
export function makeLeg(ctx: Ctx, i: number, j: number, d = -1): Leg {
  const k = i * ctx.N + j;
  return {
    fromId: ctx.nodeIds[i]!,
    toId: ctx.nodeIds[j]!,
    mode: ctx.legWalk[k] ? 'walk' : 'drive',
    durationSec: ctx.legSec[k]!,
    distanceM: ctx.legM[k]!,
    cost: (d >= 0 ? ctx.legCostByTariff[ctx.dayTariff[d]!]! : ctx.legCost)[k]!,
  };
}

/**
 * Time one day for the given visiting order. This is the single source of truth for timing:
 * the optimiser evaluates candidates with it and `schedule` records the result with it.
 */
export function simulate(
  ctx: Ctx,
  d: number,
  seq: ArrayLike<number>,
  len: number,
  out: SimOut,
  rec?: Recorder,
): void {
  const N = ctx.N;
  const s = ctx.dayStart[d]!;
  const e = ctx.dayEnd[d]!;
  let t = ctx.leave;
  let travel = 0;
  let cost = 0;
  let pen = 0;
  let bad = 0;
  let lunch = ctx.meals && len > 0 && t < LUNCH.end;
  let dinner = ctx.meals && len > 0 && t < DINNER.end;
  const legCost = ctx.legCostByTariff[ctx.dayTariff[d] ?? 0]!;
  let prev = s;
  for (let k = 0; k < len; k++) {
    const p = seq[k]!;
    if (lunch) {
      const r = mealDecision(ctx, d, seq, len, k, prev, t, LUNCH);
      if (r !== 0) {
        lunch = false;
        if (r > 0) {
          rec?.meals.push({ kind: 'lunch', afterStop: k - 1, start: t, durationMin: LUNCH.dur });
          t += LUNCH.dur;
        }
      }
    }
    if (dinner) {
      const r = mealDecision(ctx, d, seq, len, k, prev, t, DINNER);
      if (r !== 0) {
        dinner = false;
        if (r > 0) {
          rec?.meals.push({ kind: 'dinner', afterStop: k - 1, start: t, durationMin: DINNER.dur });
          t += DINNER.dur;
        }
      }
    }
    const li = prev * N + p;
    const L = ctx.legMin[li]!;
    travel += L;
    cost += legCost[li]!;
    const arrive = t + L;
    visit(ctx, d, p, arrive);
    if (vWait > 0) pen += 0.5 * vWait;
    if (vLost > 0) {
      pen += 3 * vLost;
      if (vLost * 2 > ctx.dwell[p]!) bad++;
    }
    if (vClosed) {
      bad++;
      pen += 1000;
    }
    if (rec) {
      const warnings: StopWarning[] = [];
      if (vWait > 0) warnings.push({ kind: 'before-open', waitMin: vWait, opensAt: vOpensAt });
      if (vLost > 0) warnings.push({ kind: 'cut-short', lostMin: vLost, closesAt: vClosesAt });
      if (vClosed === 1) warnings.push({ kind: 'closed' });
      if (vClosed === 2) warnings.push({ kind: 'closed-today' });
      rec.stops.push({
        placeId: ctx.nodeIds[p]!,
        legIn: makeLeg(ctx, prev, p, d),
        arrive,
        depart: vDepart,
        dwellMin: ctx.dwell[p]!,
        warnings,
      });
    }
    if (ctx.food[p]) {
      if (lunch && vStart < LUNCH.end && vDepart > LUNCH.start) lunch = false;
      if (dinner && vStart < DINNER.end && vDepart > DINNER.start) dinner = false;
    }
    t = vDepart;
    prev = p;
  }
  const bi = prev * N + e;
  const LB = ctx.legMin[bi]!;
  for (const M of MEALS) {
    const pending = M === LUNCH ? lunch : dinner;
    if (pending && t >= M.start - MEAL_EARLY && t < M.end + MEAL_LATE && t + LB > M.end) {
      rec?.meals.push({ kind: M.kind, afterStop: len - 1, start: t, durationMin: M.dur });
      t += M.dur;
    }
  }
  travel += LB;
  cost += legCost[bi]!;
  t += LB;
  if (rec) rec.legBack = makeLeg(ctx, prev, e, d);
  out.back = t;
  out.travelMin = travel;
  out.cost = cost;
  out.penalty = pen;
  out.bad = bad;
}
