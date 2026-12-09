/**
 * One neutral description of the trip's itinerary, built once from the store and used by every "take it with you"
 * output (print layout, calendar file, plain text). Google-derived content (ratings, hours that came from Google and the
 * warnings computed from them) is left out here, once, so no output can leak it (Google Maps Platform terms).
 */
import { CATEGORY_LABEL, fmtClock, type LatLng, type Place, type PlanResult, type Settings, type Stay } from '@detour/shared';
import { dayView, fmtDur, makeLookup, stayCountry, type DayView, type DayWeather, type LegItem, type MealItem, type StopItem } from '../../engine';
import { weatherView } from '../../screens/plan/model';
import { dayLinks, legLink, type MapsLink } from './mapsLinks';

export interface ItStop {
  kind: 'stop';
  placeId: string;
  name: string;
  typeLabel: string;
  address: string;
  coords: LatLng;
  mapsUrl: string;
  arrive: number;
  depart: number;
  arriveText: string;
  dwellMin: number;
  dwellText: string;
  /** Opening-hours notes ("Opens at 10:00 ..."): not present for Google-derived hours. */
  warnings: string[];
  /** The leg that arrives here: "Walk 12 min · 850 m". */
  legText: string;
  legMode: 'walk' | 'drive';
  navigateUrl: string | null;
  /** Previous point's name (for the calendar's "from"). */
  fromName: string;
}
export interface ItLeg {
  kind: 'leg';
  text: string;
  mode: 'walk' | 'drive';
  toName: string;
  navigateUrl: string | null;
  /** The way back to the end stay. */
  back: boolean;
}
export interface ItMeal {
  kind: 'meal';
  label: string;
  timeText: string;
  durationMin: number;
}
export interface ItStay {
  kind: 'start' | 'end';
  name: string;
  timeText: string;
  coords: LatLng;
}
export type ItRow = ItStay | ItLeg | ItStop | ItMeal;

export interface ItDay {
  index: number;
  date: string;
  dateLabel: string;
  weather: string;
  leaveText: string;
  backText: string;
  startStay: string;
  endStay: string;
  moved: boolean;
  rows: ItRow[];
  stops: ItStop[];
  links: MapsLink[];
  summary: string;
}
export interface Itinerary {
  title: string;
  dateRange: string;
  startDate: string;
  city: string;
  days: ItDay[];
  leftover: Array<{ name: string; typeLabel: string }>;
}

export interface ItineraryInput {
  plan: PlanResult;
  places: Place[];
  stays: Stay[];
  settings: Pick<Settings, 'days' | 'startDate'>;
  weather?: Array<DayWeather | null>;
}

const long = (d: string): string => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

export function cityOf(places: readonly Place[], plan: PlanResult): string {
  const planned = new Set([...plan.assignments.flatMap((a) => a.placeIds), ...plan.leftover]);
  const count = new Map<string, number>();
  for (const p of places) if (p.city && planned.has(p.id)) count.set(p.city, (count.get(p.city) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? '';
}

export function buildItinerary(i: ItineraryInput): Itinerary {
  const byId = new Map(i.places.map((p) => [p.id, p]));
  const lookup = makeLookup(i.places, i.stays, (st) => stayCountry(st, i.places));
  const stayOf = (id: string): Stay | undefined => i.stays.find((s) => s.id === id);
  const city = cityOf(i.places, i.plan);
  const days: ItDay[] = i.plan.days.map((day, d) => {
    const v: DayView = dayView(day, lookup);
    const start = stayOf(day.startStayId);
    const end = stayOf(day.endStayId);
    const points: LatLng[] = [];
    const modes: Array<'walk' | 'drive'> = [];
    if (start) points.push(start.coords);
    const rows: ItRow[] = [];
    let prevName = v.startStayName;
    let prev: LatLng | null = start?.coords ?? null;
    let pendingLeg: LegItem | null = null;
    const stops: ItStop[] = [];
    for (const it of v.items) {
      if (it.kind === 'start') {
        rows.push({ kind: 'start', name: it.name, timeText: it.timeText, coords: start?.coords ?? { lat: 0, lng: 0 } });
      } else if (it.kind === 'leg') {
        pendingLeg = it;
      } else if (it.kind === 'stop') {
        const s = it as StopItem;
        const p = byId.get(s.placeId);
        const coords = p?.coords;
        const google = p?.hoursSource === 'google';
        const leg = pendingLeg;
        const stop: ItStop = {
          kind: 'stop',
          placeId: s.placeId,
          name: s.name,
          typeLabel: p ? CATEGORY_LABEL[p.category] : '',
          address: p?.address ?? '',
          coords: coords ?? { lat: 0, lng: 0 },
          mapsUrl: p?.mapsUrl ?? '',
          arrive: s.arrive,
          depart: s.depart,
          arriveText: s.arriveText,
          dwellMin: s.dwellMin,
          dwellText: s.dwellText,
          warnings: google ? [] : s.warnings,
          legText: leg?.text ?? '',
          legMode: leg?.mode ?? 'drive',
          navigateUrl: prev && coords && leg ? legLink(prev, coords, leg.mode) : null,
          fromName: prevName,
        };
        if (coords) {
          points.push(coords);
          modes.push(leg?.mode ?? 'drive');
          prev = coords;
        }
        prevName = s.name;
        rows.push(stop);
        stops.push(stop);
        pendingLeg = null;
      } else if (it.kind === 'meal') {
        const m = it as MealItem;
        rows.push({ kind: 'meal', label: m.name, timeText: m.timeText, durationMin: m.durationMin });
      } else if (it.kind === 'end') {
        const leg = pendingLeg as LegItem | null;
        if (leg) {
          rows.push({ kind: 'leg', text: leg.text, mode: leg.mode, toName: it.name, navigateUrl: prev && end ? legLink(prev, end.coords, leg.mode) : null, back: true });
          if (end) {
            points.push(end.coords);
            modes.push(leg.mode);
          }
        }
        rows.push({ kind: 'end', name: it.name, timeText: it.timeText, coords: end?.coords ?? { lat: 0, lng: 0 } });
      }
    }
    // a stop's own arriving leg is shown on the stop; legs are listed as rows between stops
    const w = weatherView(i.weather?.[d] && i.weather[d]!.date === day.date ? i.weather[d] : null);
    return {
      index: d,
      date: day.date,
      dateLabel: v.dateLabel,
      weather: w ? `${w.text} (${w.title.toLowerCase()})` : '',
      leaveText: v.leaveText,
      backText: v.backText,
      startStay: v.startStayName,
      endStay: v.endStayName,
      moved: v.moved,
      rows,
      stops,
      links: stops.length > 0 ? dayLinks({ points, legModes: modes }) : [],
      summary: `${v.stops} stop${v.stops === 1 ? '' : 's'}${v.walkText ? ` · ${v.walkText} walk` : ''}${v.driveText ? ` · ${v.driveText} drive` : ''}`,
    };
  });
  const first = i.plan.days[0]?.date ?? i.settings.startDate;
  const last = i.plan.days[i.plan.days.length - 1]?.date ?? first;
  return {
    title: city ? `${city} trip` : 'Your trip',
    dateRange: first === last ? long(first) : `${long(first)} – ${long(last)}`,
    startDate: first,
    city,
    days,
    leftover: i.plan.leftover.flatMap((id) => {
      const p = byId.get(id);
      return p ? [{ name: p.name, typeLabel: CATEGORY_LABEL[p.category] }] : [];
    }),
  };
}

export { fmtDur, fmtClock };
