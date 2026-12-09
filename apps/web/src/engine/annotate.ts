import { fmtClock, fmtTime, stayNodeId } from '@detour/shared';
import type { Day, LatLng, Mode, Place, Stay, StopWarning } from '@detour/shared';

export type Crossing = 'border' | 'city' | null;

export interface NodeInfo {
  id: string;
  name: string;
  city?: string;
  countryCode?: string;
  coords?: LatLng;
  kind: 'place' | 'stay';
  place?: Place;
  stay?: Stay;
}

export interface NodeLookup {
  /** Place id or stay node id (`stay:<id>`). */
  node(id: string): NodeInfo | undefined;
  /** Stay by plain stay id. */
  stay(stayId: string): NodeInfo | undefined;
}

/**
 * Build a lookup from places + stays. Stays have no country of their own, so `stayCountry`
 * (see cost.ts) may be supplied; city defaults to the saved place's city.
 */
export function makeLookup(
  places: Place[],
  stays: Stay[],
  stayCountry?: (s: Stay) => string | undefined,
): NodeLookup {
  const byPlace = new Map(places.map((p) => [p.id, p]));
  const nodes = new Map<string, NodeInfo>();
  const stayById = new Map<string, NodeInfo>();
  for (const p of places) {
    const n: NodeInfo = { id: p.id, name: p.name, kind: 'place', place: p };
    if (p.city) n.city = p.city;
    if (p.countryCode) n.countryCode = p.countryCode;
    if (p.coords) n.coords = p.coords;
    nodes.set(p.id, n);
  }
  for (const s of stays) {
    const src = s.placeId ? byPlace.get(s.placeId) : undefined;
    const n: NodeInfo = { id: stayNodeId(s.id), name: s.name, kind: 'stay', stay: s, coords: s.coords };
    const city = src?.city;
    const cc = src?.countryCode ?? stayCountry?.(s);
    if (city) n.city = city;
    if (cc) n.countryCode = cc;
    nodes.set(n.id, n);
    stayById.set(s.id, n);
  }
  return { node: (id) => nodes.get(id), stay: (id) => stayById.get(id) };
}

/** Different country: 'border'; same country but different city: 'city'; otherwise (or unknown) null. */
export function legCrossing(
  from: { city?: string; countryCode?: string } | undefined,
  to: { city?: string; countryCode?: string } | undefined,
): Crossing {
  if (!from || !to) return null;
  if (from.countryCode && to.countryCode && from.countryCode !== to.countryCode) return 'border';
  if (from.countryCode && to.countryCode && from.city && to.city && from.city !== to.city) return 'city';
  return null;
}

/** Same wording as the prototype. `closesAt` (minutes) enriches the "closed" text when known. */
export function warningText(w: StopWarning, extra: { closesAt?: number } = {}): string {
  switch (w.kind) {
    case 'before-open':
      return `Opens ${fmtTime(w.opensAt)} — ${Math.round(w.waitMin)} min wait`;
    case 'cut-short':
      return `Closes ${fmtTime(w.closesAt)} — visit cut by ${Math.round(w.lostMin)} min`;
    case 'closed':
      return extra.closesAt === undefined
        ? 'Closed by the time you arrive'
        : `Closed by the time you arrive (${fmtTime(extra.closesAt)})`;
    case 'closed-today':
      return 'Closed on this day';
  }
}

/** Prototype dur(): "45 min", "2 h", "1 h 20". */
export function fmtDur(min: number): string {
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60}` : ''}`;
}

/** Prototype distance: under 1 km in metres, else one decimal km. */
export function fmtDist(m: number): string {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
}

/** en-GB short date, e.g. "Mon 8 Dec" (depends on the runtime's ICU for the comma). */
export function dayDateLabel(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// ───────────── day timeline ─────────────

export interface LegItem {
  kind: 'leg';
  mode: Mode;
  fromId: string;
  toId: string;
  min: number;
  km: number;
  cost: number;
  cross: Crossing;
  /** Destination name / city / country for the "Crosses into" and "→ city" tags. */
  toName: string;
  toCity?: string;
  toCountryCode?: string;
  /** "Walk 12 min · 850 m" */
  text: string;
  /** True for the leg that goes to the end stay. */
  back: boolean;
}
export interface StartItem {
  kind: 'start';
  time: number;
  timeText: string;
  stayId: string;
  name: string;
}
export interface StopItem {
  kind: 'stop';
  placeId: string;
  /** 0-based position in the day. */
  index: number;
  name: string;
  arrive: number;
  arriveText: string;
  depart: number;
  dwellMin: number;
  dwellText: string;
  warnings: string[];
}
export interface MealItem {
  kind: 'meal';
  meal: 'lunch' | 'dinner';
  name: string;
  time: number;
  timeText: string;
  durationMin: number;
}
export interface EndItem {
  kind: 'end';
  time: number;
  timeText: string;
  stayId: string;
  name: string;
  /** Start and end stay differ ("Check in at" / "New stay tonight"). */
  moved: boolean;
  lateMin: number;
}
export type TimelineItem = StartItem | LegItem | StopItem | MealItem | EndItem;

export interface DayView {
  index: number;
  date: string;
  dateLabel: string;
  startStayName: string;
  endStayName: string;
  /** "Sleeps at X" is shown when true. */
  moved: boolean;
  items: TimelineItem[];
  stops: number;
  walkText: string;
  driveText: string;
  lateMin: number;
  leaveText: string;
  backText: string;
}

const weekday = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Latest closing time on that date for a place, for the "closed" warning wording. */
function closingTime(place: Place | undefined, date: string, arrive: number): number | undefined {
  const day = place?.hours?.[weekday(date)];
  if (!day || day.length === 0) return undefined;
  const past = day.filter((iv) => iv.close <= arrive + 1);
  const iv = (past.length ? past : day).reduce((a, b) => (b.close > a.close ? b : a));
  return iv.close % 1440;
}

/**
 * Ordered timeline the UI renders: start, then for each stop its leg, the stop and any meal that
 * follows it (a meal before the first stop comes right after the start), then the leg back and
 * the end. The leg back is omitted when it is zero-length.
 */
export function dayView(day: Day, lookup: NodeLookup): DayView {
  const info = (id: string): NodeInfo | undefined => lookup.node(id);
  const startStay = lookup.stay(day.startStayId);
  const endStay = lookup.stay(day.endStayId);
  const moved = day.startStayId !== day.endStayId;
  const mealsAfter = (i: number): MealItem[] =>
    day.meals
      .filter((m) => m.afterStop === i)
      .map((m) => ({
        kind: 'meal' as const,
        meal: m.kind,
        name: m.kind === 'lunch' ? 'Lunch break' : 'Dinner',
        time: m.start,
        timeText: fmtClock(m.start),
        durationMin: m.durationMin,
      }));
  const legItem = (l: Day['legBack'], back: boolean): LegItem => {
    const to = info(l.toId);
    const min = Math.max(1, Math.round(l.durationSec / 60));
    const item: LegItem = {
      kind: 'leg',
      mode: l.mode,
      fromId: l.fromId,
      toId: l.toId,
      min,
      km: l.distanceM / 1000,
      cost: l.cost,
      cross: legCrossing(info(l.fromId), to),
      toName: to?.name ?? '',
      text: `${l.mode === 'walk' ? 'Walk' : 'Drive'} ${fmtDur(min)} · ${fmtDist(l.distanceM)}`,
      back,
    };
    if (to?.city) item.toCity = to.city;
    if (to?.countryCode) item.toCountryCode = to.countryCode;
    return item;
  };

  const items: TimelineItem[] = [
    { kind: 'start', time: day.leave, timeText: fmtClock(day.leave), stayId: day.startStayId, name: startStay?.name ?? '' },
    ...mealsAfter(-1),
  ];
  day.stops.forEach((s, i) => {
    const place = info(s.placeId)?.place;
    items.push(legItem(s.legIn, false));
    items.push({
      kind: 'stop',
      placeId: s.placeId,
      index: i,
      name: info(s.placeId)?.name ?? s.placeId,
      arrive: s.arrive,
      arriveText: fmtClock(s.arrive),
      depart: s.depart,
      dwellMin: s.dwellMin,
      dwellText: fmtDur(s.dwellMin),
      warnings: s.warnings.map((w) => warningText(w, { closesAt: closingTime(place, day.date, s.arrive) })),
    });
    items.push(...mealsAfter(i));
  });
  if (day.legBack.durationSec > 0 || day.legBack.distanceM > 0) items.push(legItem(day.legBack, true));
  items.push({
    kind: 'end',
    time: day.back,
    timeText: fmtClock(day.back),
    stayId: day.endStayId,
    name: endStay?.name ?? '',
    moved,
    lateMin: day.lateMin,
  });

  return {
    index: day.index,
    date: day.date,
    dateLabel: dayDateLabel(day.date),
    startStayName: startStay?.name ?? '',
    endStayName: endStay?.name ?? '',
    moved,
    items,
    stops: day.stops.length,
    walkText: day.walkSec > 0 ? fmtDur(Math.round(day.walkSec / 60)) : '',
    driveText: day.driveSec > 0 ? fmtDur(Math.round(day.driveSec / 60)) : '',
    lateMin: day.lateMin,
    leaveText: fmtClock(day.leave),
    backText: fmtClock(day.back),
  };
}
