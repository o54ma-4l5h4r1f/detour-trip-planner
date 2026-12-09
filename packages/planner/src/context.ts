import { PACE_DWELL, stayForNight, stayNodeId } from '@detour/shared';
import type { HoursInterval, PlannerPlace, ScheduleInput, Stay, TaxiTariff, WeeklyHours } from '@detour/shared';
import { straightLineLeg } from './matrix';

/** Opening hours of one place on one trip day. null in Ctx.hours = unconstrained. */
export interface DayHours {
  /** Sorted by open; includes the previous weekday's after-midnight spill-over (shifted by -1440). */
  ivs: HoursInterval[];
  /** The weekday itself has no intervals. */
  closedToday: boolean;
}

/**
 * Pre-computed, index-based view of a ScheduleInput.
 * Node indices: places 0..P-1 (deduplicated input order), then stays P..N-1.
 */
export interface Ctx {
  P: number;
  N: number;
  places: PlannerPlace[];
  placeIdx: Map<string, number>;
  stays: Stay[];
  nodeIds: string[];
  /** Flattened N×N leg tables (index i*N+j). legMin = Infinity when unreachable. */
  legMin: Float64Array;
  legSec: Float64Array;
  legM: Float64Array;
  /** Leg costs priced with `settings.taxi` (the tariff of days without their own one). */
  legCost: Float64Array;
  /** Leg costs per distinct tariff: index 0 = `settings.taxi`, more when `taxiByDay` differs from it. */
  legCostByTariff: Float64Array[];
  /** Per day: index into `legCostByTariff`. */
  dayTariff: Int32Array;
  legWalk: Uint8Array;
  /** 1 when the travel matrix itself has a finite time for the pair (independent of fallback). */
  rawFinite: Uint8Array;
  dwell: Float64Array;
  food: Uint8Array;
  must: Uint8Array;
  /** In the matrix and reachable to/from the stays of at least one day. */
  reachable: Uint8Array;
  days: number;
  /** Node index of the start / end stay per day; -1 when there are no stays. */
  dayStart: Int32Array;
  dayEnd: Int32Array;
  dayStartStayId: string[];
  dayEndStayId: string[];
  dates: string[];
  /** Index d*P+p. */
  hours: (DayHours | null)[];
  leave: number;
  backBy: number;
  meals: boolean;
  budget: number | null;
}

/** A back-by time at or before the leave time means "next day" (the data model allows up to 2880). */
export function effectiveBackBy(leave: number, backBy: number): number {
  return backBy <= leave ? backBy + 1440 : backBy;
}

const fin = (x: unknown): number =>
  typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : Number.POSITIVE_INFINITY;

const round2 = (x: number): number => Math.round(x * 100) / 100;

export function dwellFor(
  p: PlannerPlace,
  pace: ScheduleInput['settings']['pace'],
  overrides: Record<string, number> | undefined,
): number {
  const o = overrides?.[p.id];
  if (typeof o === 'number' && Number.isFinite(o) && o >= 0) return o;
  const base = Number.isFinite(p.visitMinutes) && p.visitMinutes > 0 ? p.visitMinutes : 0;
  const mult = PACE_DWELL[pace] ?? 1;
  return Math.round((base * mult) / 5) * 5;
}

function dayHours(h: WeeklyHours | null | undefined, wd: number): DayHours | null {
  if (!h || wd < 0) return null;
  const own = h[wd];
  if (!Array.isArray(own)) return null;
  const prev = h[(wd + 6) % 7];
  const ivs: HoursInterval[] = [];
  if (Array.isArray(prev)) {
    for (const iv of prev) {
      if (iv.close > 1440) ivs.push({ open: iv.open - 1440, close: iv.close - 1440 });
    }
  }
  for (const iv of own) ivs.push({ open: iv.open, close: iv.close });
  ivs.sort((a, b) => a.open - b.open || a.close - b.close);
  return { ivs, closedToday: own.length === 0 };
}

/**
 * @param fallback when true, pairs the matrix cannot route (missing / Infinity) are estimated
 * from coordinates so a user-chosen order can always be timed. The optimiser uses fallback=false.
 */
export function buildCtx(input: ScheduleInput, fallback: boolean): Ctx {
  const s = input.settings;
  const places: PlannerPlace[] = [];
  const placeIdx = new Map<string, number>();
  for (const pl of input.places ?? []) {
    if (!placeIdx.has(pl.id)) {
      placeIdx.set(pl.id, places.length);
      places.push(pl);
    }
  }
  const stays: Stay[] = [];
  const stayIdx = new Map<string, number>();
  for (const st of input.stays ?? []) {
    if (!stayIdx.has(st.id)) {
      stayIdx.set(st.id, stays.length);
      stays.push(st);
    }
  }
  const P = places.length;
  const N = P + stays.length;
  const nodeIds = [...places.map((p) => p.id), ...stays.map((st) => stayNodeId(st.id))];
  const coords = [...places.map((p) => p.coords), ...stays.map((st) => st.coords)];

  const tr = input.travel;
  const mIdx = new Map<string, number>();
  (tr?.ids ?? []).forEach((id, i) => {
    if (!mIdx.has(id)) mIdx.set(id, i);
  });
  const nodeM = nodeIds.map((id) => mIdx.get(id) ?? -1);

  const legMin = new Float64Array(N * N);
  const legSec = new Float64Array(N * N);
  const legM = new Float64Array(N * N);
  const legCost = new Float64Array(N * N);
  // distinct tariffs (settings.taxi first), and which one each day uses
  const tariffs: TaxiTariff[] = [s.taxi];
  const tariffKey = (t: TaxiTariff): string => `${t.base}|${t.perKm}|${t.perMin}|${t.minimum}`;
  const keys = [tariffKey(s.taxi)];
  const dayTariffIdx: number[] = [];
  const nDays = Math.max(0, Math.floor(Number.isFinite(s.days) ? s.days : 0));
  for (let d = 0; d < nDays; d++) {
    const t = input.taxiByDay?.[d];
    if (!t) {
      dayTariffIdx.push(0);
      continue;
    }
    const k = tariffKey(t);
    let i = keys.indexOf(k);
    if (i < 0) {
      i = keys.length;
      keys.push(k);
      tariffs.push(t);
    }
    dayTariffIdx.push(i);
  }
  const legCostByTariff: Float64Array[] = tariffs.map((_, i) => (i === 0 ? legCost : new Float64Array(N * N)));
  const legWalk = new Uint8Array(N * N);
  const rawFinite = new Uint8Array(N * N);
  const walkLimitSec = (Number.isFinite(s.walkLimitMin) ? s.walkLimitMin : 0) * 60;
  const taxiCost = (taxi: TaxiTariff, sec: number, m: number): number =>
    round2(Math.max(taxi.minimum, taxi.base + (taxi.perKm * m) / 1000 + (taxi.perMin * sec) / 60));

  const setLeg = (k: number, w: number, wm: number, dr: number, dm: number): void => {
    if (w <= walkLimitSec || (!Number.isFinite(dr) && Number.isFinite(w))) {
      legWalk[k] = 1;
      legSec[k] = w;
      legM[k] = wm;
      for (const c of legCostByTariff) c[k] = 0;
    } else if (Number.isFinite(dr)) {
      legWalk[k] = 0;
      legSec[k] = dr;
      legM[k] = dm;
      tariffs.forEach((t, i) => (legCostByTariff[i]![k] = taxiCost(t, dr, dm)));
    } else {
      legWalk[k] = 0;
      legSec[k] = Number.POSITIVE_INFINITY;
      legM[k] = Number.POSITIVE_INFINITY;
      for (const c of legCostByTariff) c[k] = Number.POSITIVE_INFINITY;
    }
    legMin[k] = Math.round(legSec[k]! / 60);
  };

  for (let i = 0; i < N; i++) {
    const mi = nodeM[i]!;
    for (let j = 0; j < N; j++) {
      const k = i * N + j;
      if (i === j) {
        legWalk[k] = 1;
        rawFinite[k] = mi >= 0 ? 1 : 0;
        continue;
      }
      const mj = nodeM[j]!;
      let w = Number.POSITIVE_INFINITY;
      let dr = Number.POSITIVE_INFINITY;
      let wm = 0;
      let dm = 0;
      if (mi >= 0 && mj >= 0 && tr) {
        w = fin(tr.walkSec?.[mi]?.[mj]);
        dr = fin(tr.driveSec?.[mi]?.[mj]);
        wm = fin(tr.walkM?.[mi]?.[mj]);
        dm = fin(tr.driveM?.[mi]?.[mj]);
      }
      const finite = Number.isFinite(w) || Number.isFinite(dr);
      rawFinite[k] = finite ? 1 : 0;
      if (finite) {
        if (!Number.isFinite(wm) || !Number.isFinite(dm)) {
          const est = straightLineLeg(coords[i]!, coords[j]!).m;
          if (!Number.isFinite(wm)) wm = est;
          if (!Number.isFinite(dm)) dm = est;
        }
        setLeg(k, w, wm, dr, dm);
      } else if (fallback && coords[i] && coords[j]) {
        const est = straightLineLeg(coords[i]!, coords[j]!);
        setLeg(k, est.walkSec, est.m, est.driveSec, est.m);
      } else {
        setLeg(k, w, 0, dr, 0);
      }
    }
  }

  const days = Math.max(0, Math.floor(Number.isFinite(s.days) ? s.days : 0));
  const dayStart = new Int32Array(days).fill(-1);
  const dayEnd = new Int32Array(days).fill(-1);
  const dayStartStayId: string[] = [];
  const dayEndStayId: string[] = [];
  for (let d = 0; d < days; d++) {
    const a = stays.length ? stayForNight(stays, d === 0 ? 0 : d - 1) : undefined;
    const b = stays.length ? (d === days - 1 ? a : stayForNight(stays, d)) : undefined;
    dayStartStayId.push(a?.id ?? '');
    dayEndStayId.push(b?.id ?? '');
    if (a && b) {
      dayStart[d] = P + stayIdx.get(a.id)!;
      dayEnd[d] = P + stayIdx.get(b.id)!;
    }
  }

  const dwell = new Float64Array(P);
  const food = new Uint8Array(P);
  const must = new Uint8Array(P);
  const reachable = new Uint8Array(P);
  for (let p = 0; p < P; p++) {
    const pl = places[p]!;
    dwell[p] = dwellFor(pl, s.pace, input.dwellOverrides);
    food[p] = pl.category === 'food' ? 1 : 0;
    must[p] = pl.mustSee ? 1 : 0;
    if (nodeM[p]! < 0) continue;
    for (let d = 0; d < days; d++) {
      const a = dayStart[d]!;
      const b = dayEnd[d]!;
      if (a >= 0 && rawFinite[a * N + p] && rawFinite[p * N + b]) {
        reachable[p] = 1;
        break;
      }
    }
  }

  const dates: string[] = [];
  const weekdays: number[] = [];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.startDate ?? '');
  const base = m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : Number.NaN;
  for (let d = 0; d < days; d++) {
    if (Number.isNaN(base)) {
      dates.push('');
      weekdays.push(-1);
    } else {
      const dt = new Date(base + d * 86_400_000);
      dates.push(dt.toISOString().slice(0, 10));
      weekdays.push(dt.getUTCDay());
    }
  }
  const hours: (DayHours | null)[] = new Array<DayHours | null>(days * P).fill(null);
  for (let p = 0; p < P; p++) {
    const h = places[p]!.hours;
    if (!h) continue;
    const byWd = new Map<number, DayHours | null>();
    for (let d = 0; d < days; d++) {
      const wd = weekdays[d]!;
      let dh = byWd.get(wd);
      if (dh === undefined) {
        dh = dayHours(h, wd);
        byWd.set(wd, dh);
      }
      hours[d * P + p] = dh;
    }
  }

  return {
    P,
    N,
    places,
    placeIdx,
    stays,
    nodeIds,
    legMin,
    legSec,
    legM,
    legCost,
    legCostByTariff,
    dayTariff: Int32Array.from(dayTariffIdx),
    legWalk,
    rawFinite,
    dwell,
    food,
    must,
    reachable,
    days,
    dayStart,
    dayEnd,
    dayStartStayId,
    dayEndStayId,
    dates,
    hours,
    leave: s.leaveTime,
    backBy: effectiveBackBy(s.leaveTime, s.backBy),
    meals: !!s.mealBreaks,
    budget:
      typeof s.transportBudget === 'number' && Number.isFinite(s.transportBudget)
        ? s.transportBudget
        : null,
  };
}
