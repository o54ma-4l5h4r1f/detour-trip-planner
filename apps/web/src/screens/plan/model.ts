import { fmtTime, type Day, type PlanResult, type Stop, type WeeklyHours } from '@detour/shared';
import { fmtDur, formatMoney, type DayView, type DayWeather, type StopItem } from '../../engine';

/** "3 days in Istanbul & Ankara & beyond" (prototype wording). */
export function planHeading(days: number, cities: string[]): string {
  const uniq = [...new Set(cities.filter(Boolean))];
  return `${days} day${days > 1 ? 's' : ''} in ${uniq.slice(0, 2).join(' & ') || '—'}${uniq.length > 2 ? ' & beyond' : ''}`;
}

export interface OverviewStats {
  places: number;
  walkKm: string;
  driveKm: number;
  cost: string;
  /** "of $200" or "transport" when no budget is set. */
  costLabel: string;
  /** 0..100 fill of the budget bar; null without a budget. */
  fill: number | null;
  over: boolean;
}

export function overviewStats(plan: PlanResult, currency: string, budget: number | null, locale?: string): OverviewStats {
  const walkM = plan.days.reduce((a, d) => a + d.walkM, 0);
  const driveM = plan.days.reduce((a, d) => a + d.driveM, 0);
  const cost = plan.totals.cost;
  const hasBudget = budget !== null && budget > 0;
  return {
    places: plan.days.reduce((a, d) => a + d.stops.length, 0),
    walkKm: (walkM / 1000).toFixed(1),
    driveKm: Math.round(driveM / 1000),
    cost: formatMoney(cost, currency, locale),
    costLabel: hasBudget ? `of ${formatMoney(budget, currency, locale)}` : 'transport',
    fill: hasBudget ? Math.min(100, (cost / Math.max(1, budget)) * 100) : null,
    over: hasBudget && cost > budget,
  };
}

/** The leftover callout; null when every must-see is planned. */
export function unfitNote(mustSees: number): string | null {
  if (mustSees <= 0) return null;
  return `${mustSees} must-see${mustSees === 1 ? '' : 's'} didn’t fit — add a day or loosen the pace`;
}

export interface OverviewDay {
  index: number;
  free: boolean;
  /** "09:00" / "19:30" or null for a free day. */
  leave: string | null;
  back: string | null;
  sleeps: string | null;
  late: string | null;
}

export function overviewDay(v: DayView): OverviewDay {
  const free = v.stops === 0;
  return {
    index: v.index,
    free,
    leave: free ? null : v.leaveText,
    back: free ? null : v.backText,
    sleeps: v.moved ? v.endStayName : null,
    late: v.lateMin > 0 ? `Back ${fmtDur(v.lateMin)} late` : null,
  };
}

const intervalText = (open: number, close: number): string => `${fmtTime(open)}–${fmtTime(close)}`;

/** "Open 09:00–17:00", "Open 24 h", "Closed today"; null when the hours are unknown. */
export function hoursLabel(hours: WeeklyHours | null | undefined, date: string): string | null {
  if (!hours) return null;
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const day = hours[d.getUTCDay()];
  if (!day) return null;
  if (day.length === 0) return 'Closed today';
  if (day.some((iv) => iv.open <= 0 && iv.close >= 1440)) return 'Open 24 h';
  return `Open ${day.map((iv) => intervalText(iv.open, iv.close)).join(', ')}`;
}

/** When the visit really starts if the stop had to wait for opening ("10:00"), else null. */
export function visitStart(stop: Pick<Stop, 'warnings'>): string | null {
  const w = stop.warnings.find((x) => x.kind === 'before-open');
  return w && w.kind === 'before-open' && w.waitMin > 0 ? fmtTime(w.opensAt) : null;
}

export interface WeatherView {
  text: string;
  colour: string;
  title: string;
}

/** Nothing (null) rather than made-up data while loading or after a failure. */
export function weatherView(w: DayWeather | null | undefined): WeatherView | null {
  if (!w) return null;
  return {
    text: `${w.tMaxC}° ${w.label}`,
    colour: w.colour,
    title: w.source === 'forecast' ? 'Forecast' : 'Typical for this date',
  };
}

export interface DayStats {
  leave: string;
  backLabel: 'back' | 'check in';
  back: string;
  onFoot: string;
  cost: string;
  byCar: string;
}

export function dayStats(day: Day, v: DayView, currency: string, locale?: string): DayStats {
  return {
    leave: v.leaveText,
    backLabel: v.moved ? 'check in' : 'back',
    back: v.backText,
    onFoot: fmtDur(Math.round(day.walkSec / 60)),
    cost: formatMoney(day.cost, currency, locale),
    byCar: `${fmtDur(Math.round(day.driveSec / 60))} by car`,
  };
}

/** Warning flag of a stop in the overview ("hours"). */
export const stopHasWarning = (s: Pick<StopItem, 'warnings'>): boolean => s.warnings.length > 0;

/** Live-region text after a manual move. `day` -1 = Later; position is 1-based. */
export function moveAnnouncement(name: string, day: number, position: number, total: number): string {
  if (day < 0) return `Moved ${name} to Later`;
  return `Moved ${name} to Day ${day + 1}, position ${position}${total > 1 ? ` of ${total}` : ''}`;
}

/** Live-region text after ↑/↓ inside a day. */
export function nudgeAnnouncement(name: string, position: number, total: number, moved: boolean): string {
  return moved ? `Moved ${name} to position ${position} of ${total}` : `${name} is already ${position === 1 ? 'first' : 'last'}`;
}

/** Truthful footnote of the day detail (travel times are estimates until real ones arrive). */
export function dayFootnote(travelReal: boolean, partial = false): string {
  return `Drag a stop onto another stop to reorder, or onto a day tab to move it — or use the arrows and “Move to…”. ${
    travelReal
      ? 'Travel times are real road times.'
      : partial
        ? 'Some travel times are still estimates; the rest are real road times.'
        : 'Travel times are estimates until real road times arrive.'
  } Opening hours come from OpenStreetMap when known.`;
}

/** Day detail needs a view index inside the plan; anything else falls back to the overview. */
export function clampView(view: 'all' | 'board' | number, days: number): 'all' | 'board' | number {
  return typeof view === 'number' && (view < 0 || view >= days) ? 'all' : view;
}
