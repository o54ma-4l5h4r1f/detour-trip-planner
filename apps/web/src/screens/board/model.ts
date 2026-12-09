import { CATEGORY_LABEL, type Category, type PlanResult } from '@detour/shared';
import { fmtDur, formatMoney, type DayView, type NodeLookup } from '../../engine';
import type { DayWeather } from '../../engine/weather';
import { dayColour } from '../../lib/constants';
import { regionName } from '../../lib/regions';
import type { Place } from '@detour/shared';

export interface BoardCard {
  id: string;
  place: Place;
  name: string;
  mustSee: boolean;
  category: Category;
  /** Time spent text for a scheduled stop; undefined in the "Later" column. */
  arrive?: string;
  dwell?: string;
  typeLabel: string;
  /** Meta line as plain text: "09:20 · 45 min · Café" or "Café · Istanbul". */
  meta: string;
  warnings: string[];
  /** Position buttons: both false in the "Later" column (they are not shown there). */
  canUp: boolean;
  canDown: boolean;
  /** The place carries a photo (it may still be loading): the card shows the photo layout once the image is ready. */
  hasPhoto: boolean;
  /** The place has a position, so a photo may be looked up for it (Commons nearby, Openverse, aerial view). */
  canPhoto: boolean;
}

/**
 * The day's cover: the stop with the highest popularity among those that have a photo, else the first with one.
 * Null when no stop of the day has a photo.
 */
export function bestPhotoPlace(places: readonly Place[]): Place | null {
  let best: Place | null = null;
  for (const p of places) {
    if (!p.photos?.[0]) continue;
    if (!best || (p.popularity ?? -1) > (best.popularity ?? -1)) best = p;
  }
  return best;
}

export interface BoardLeg {
  kind: 'leg';
  key: string;
  mode: 'walk' | 'drive';
  text: string;
  /** Border crossing: country name; city: the city; else none. */
  tag: { kind: 'border' | 'city'; text: string } | null;
}
export interface BoardMeal {
  kind: 'meal';
  key: string;
  text: string;
}
export interface BoardStop {
  kind: 'card';
  key: string;
  card: BoardCard;
}
export type BoardRow = BoardLeg | BoardMeal | BoardStop;

export interface BoardColumn {
  day: number;
  colour: string;
  dateLabel: string;
  weather: { colour: string; text: string } | null;
  times: string;
  late: string | null;
  locked: boolean;
  stats: string;
  startName: string;
  endLabel: 'Back at' | 'Check in at';
  endName: string;
  endTime: string;
  rows: BoardRow[];
  /** Stop whose photo backs the day header (null: no photo on this day). */
  cover: Place | null;
}

export interface Board {
  columns: BoardColumn[];
  later: BoardCard[];
}

export interface BoardInput {
  views: DayView[];
  plan: PlanResult;
  lookup: NodeLookup;
  currency: string;
  locale?: string | undefined;
  weather?: ReadonlyArray<DayWeather | null> | undefined;
}

const typeOf = (p: Place): string => CATEGORY_LABEL[p.category];

/** Everything the board shows, derived from the day views (no store access: easy to test). */
export function buildBoard(inp: BoardInput): Board {
  const place = (id: string): Place | undefined => inp.lookup.node(id)?.place;
  const columns = inp.views.map((v): BoardColumn => {
    const day = inp.plan.days[v.index];
    const rows: BoardRow[] = [];
    v.items.forEach((it, i) => {
      if (it.kind === 'leg') {
        const tag = it.cross === 'border' && it.toCountryCode ? { kind: 'border' as const, text: regionName(it.toCountryCode) } : it.cross === 'city' && it.toCity ? { kind: 'city' as const, text: it.toCity } : null;
        const cost = it.cost > 0 ? ` · ${formatMoney(it.cost, inp.currency, inp.locale)}` : '';
        rows.push({ kind: 'leg', key: `l${i}`, mode: it.mode, text: `${it.mode === 'walk' ? 'Walk' : 'Drive'} ${fmtDur(it.min)}${cost}`, tag });
      } else if (it.kind === 'meal') {
        rows.push({ kind: 'meal', key: `m${i}`, text: `${it.name} · ${it.timeText}` });
      } else if (it.kind === 'stop') {
        const p = place(it.placeId);
        if (!p) return;
        rows.push({
          kind: 'card',
          key: it.placeId,
          card: {
            id: it.placeId,
            place: p,
            name: it.name,
            mustSee: p.mustSee,
            category: p.category,
            arrive: it.arriveText,
            dwell: it.dwellText,
            typeLabel: typeOf(p),
            meta: `${it.arriveText} · ${it.dwellText} · ${typeOf(p)}`,
            warnings: it.warnings,
            canUp: it.index > 0,
            canDown: it.index < v.stops - 1,
            hasPhoto: !!p.photos?.[0],
            canPhoto: !!p.coords,
          },
        });
      }
    });
    const w = inp.weather?.[v.index] ?? null;
    return {
      day: v.index,
      colour: dayColour(v.index),
      dateLabel: v.dateLabel,
      weather: w ? { colour: w.colour, text: `${w.tMaxC}°` } : null,
      times: `${v.leaveText} → ${v.backText}`,
      late: v.lateMin > 0 ? `${fmtDur(v.lateMin)} late` : null,
      locked: !!day?.locked,
      stats: `${v.stops} ${v.stops === 1 ? 'stop' : 'stops'} · ${v.walkText || '0 min'} walk · ${v.driveText || '0 min'} drive · ${formatMoney(day?.cost ?? 0, inp.currency, inp.locale)}`,
      startName: v.startStayName,
      endLabel: v.moved ? 'Check in at' : 'Back at',
      endName: v.endStayName,
      endTime: v.backText,
      rows,
      cover: bestPhotoPlace(rows.flatMap((r) => (r.kind === 'card' ? [r.card.place] : []))),
    };
  });
  const later: BoardCard[] = [];
  for (const id of inp.plan.leftover) {
    const p = place(id);
    if (!p) continue;
    later.push({
      id,
      place: p,
      name: p.name,
      mustSee: p.mustSee,
      category: p.category,
      typeLabel: typeOf(p),
      meta: p.city ? `${typeOf(p)} · ${p.city}` : typeOf(p),
      warnings: [],
      canUp: false,
      canDown: false,
      hasPhoto: !!p.photos?.[0],
      canPhoto: !!p.coords,
    });
  }
  return { columns, later };
}
