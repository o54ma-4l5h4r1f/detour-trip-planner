import type { Day, DayAssignment, Leg, PlanResult, ScheduleInput } from '@detour/shared';
import { buildCtx } from './context';
import type { Ctx } from './context';
import { newSimOut, simulate } from './simulate';
import type { Recorder } from './simulate';

const round2 = (x: number): number => Math.round(x * 100) / 100;

const emptyLeg = (id: string): Leg => ({
  fromId: id,
  toId: id,
  mode: 'walk',
  durationSec: 0,
  distanceM: 0,
  cost: 0,
});

/**
 * Normalised day sequences: duplicates dropped (first occurrence wins), ids unknown to `places`
 * dropped, places moved out only when there are no stays to time them from (pairs the matrix cannot
 * route are estimated from coordinates, never dropped).
 */
export interface Normalised {
  seqs: number[][];
  locked: boolean[];
  leftover: number[];
}

export function normalise(ctx: Ctx, assignments: DayAssignment[], leftover: string[]): Normalised {
  const seen = new Uint8Array(ctx.P);
  const seqs: number[][] = [];
  const locked: boolean[] = [];
  const moved: number[] = [];
  const take = (id: string): number => {
    const p = ctx.placeIdx.get(id);
    if (p === undefined || seen[p]) return -1;
    seen[p] = 1;
    return p;
  };
  const list = assignments ?? [];
  for (let d = 0; d < ctx.days; d++) {
    const a = list[d];
    const seq: number[] = [];
    const canTime = ctx.dayStart[d]! >= 0;
    for (const id of a?.placeIds ?? []) {
      const p = take(id);
      if (p < 0) continue;
      if (canTime) seq.push(p);
      else moved.push(p);
    }
    seqs.push(seq);
    locked.push(a?.locked === true);
  }
  for (let d = ctx.days; d < list.length; d++) {
    for (const id of list[d]?.placeIds ?? []) {
      const p = take(id);
      if (p >= 0) moved.push(p);
    }
  }
  const left: number[] = [];
  for (const id of leftover ?? []) {
    const p = take(id);
    if (p >= 0) left.push(p);
  }
  left.push(...moved);
  for (let p = 0; p < ctx.P; p++) if (!seen[p]) left.push(p);
  return { seqs, locked, leftover: left };
}

export function buildResult(ctx: Ctx, norm: Normalised): PlanResult {
  const out = newSimOut();
  const days: Day[] = [];
  const totals = {
    stops: 0,
    walkLegs: 0,
    driveLegs: 0,
    walkSec: 0,
    driveSec: 0,
    cost: 0,
    overBudget: false,
  };
  for (let d = 0; d < ctx.days; d++) {
    const seq = norm.seqs[d]!;
    const day: Day = {
      index: d,
      date: ctx.dates[d]!,
      startStayId: ctx.dayStartStayId[d]!,
      endStayId: ctx.dayEndStayId[d]!,
      leave: ctx.leave,
      back: ctx.leave,
      lateMin: 0,
      stops: [],
      legBack: emptyLeg(''),
      meals: [],
      walkSec: 0,
      driveSec: 0,
      walkM: 0,
      driveM: 0,
      cost: 0,
      locked: norm.locked[d]!,
    };
    if (ctx.dayStart[d]! >= 0) {
      const rec: Recorder = { stops: [], meals: [], legBack: null };
      simulate(ctx, d, seq, seq.length, out, rec);
      day.stops = rec.stops;
      day.meals = rec.meals;
      day.legBack = rec.legBack!;
      day.back = out.back;
      const idle = rec.stops.length === 0 && ctx.dayStart[d] === ctx.dayEnd[d];
      day.lateMin = idle ? 0 : Math.max(0, out.back - ctx.backBy);
      let cost = 0;
      for (const leg of [...rec.stops.map((st) => st.legIn), rec.legBack!]) {
        if (leg.fromId === leg.toId) continue;
        if (leg.mode === 'walk') {
          day.walkSec += leg.durationSec;
          day.walkM += leg.distanceM;
          totals.walkLegs++;
        } else {
          day.driveSec += leg.durationSec;
          day.driveM += leg.distanceM;
          totals.driveLegs++;
        }
        cost += leg.cost;
      }
      day.cost = round2(cost);
    }
    totals.stops += day.stops.length;
    totals.walkSec += day.walkSec;
    totals.driveSec += day.driveSec;
    totals.cost += day.cost;
    days.push(day);
  }
  totals.cost = round2(totals.cost);
  totals.overBudget = ctx.budget !== null && totals.cost > ctx.budget + 1e-9;
  const leftover = norm.leftover.map((p) => ctx.places[p]!.id);
  return {
    assignments: norm.seqs.map((seq, d) => ({
      placeIds: seq.map((p) => ctx.places[p]!.id),
      locked: norm.locked[d]!,
    })),
    days,
    leftover,
    unfitMustSees: norm.leftover.filter((p) => ctx.must[p]).map((p) => ctx.places[p]!.id),
    totals,
  };
}

/**
 * Time the given assignments without reordering anything. Days may come out late or with
 * warnings. Places the matrix cannot route are estimated from coordinates; places are moved to the
 * leftover only when there are no stays; ids not present in `places` are dropped; places mentioned nowhere are appended
 * to the leftover (input order) so every place appears exactly once.
 */
export function schedule(
  assignments: DayAssignment[],
  leftover: string[],
  input: ScheduleInput,
): PlanResult {
  const ctx = buildCtx(input, true);
  return buildResult(ctx, normalise(ctx, assignments, leftover));
}
