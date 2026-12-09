/**
 * Shared data model and contracts for Detour.
 * This file is the contract between importer, planner, web UI and worker.
 * Times of day are minutes from local midnight (0..1439; values > 1440 mean "past midnight").
 * Durations are seconds for travel, minutes for dwell. Distances are metres.
 */

// ───────────────────────── Categories ─────────────────────────

export const CATEGORIES = [
  'food',
  'cafe',
  'viewpoint',
  'nature',
  'water',
  'culture',
  'shopping',
  'activity',
  'transport',
  'stay',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

export const CATEGORY_LABEL: Record<Category, string> = {
  food: 'Food',
  cafe: 'Café',
  viewpoint: 'Viewpoint',
  nature: 'Nature',
  water: 'Water',
  culture: 'Culture',
  shopping: 'Shopping',
  activity: 'Activity',
  transport: 'Transport',
  stay: 'Stay',
  other: 'Other',
};

/** Default time spent at a place of each category, in minutes (before pace multiplier). */
export const DEFAULT_VISIT_MIN: Record<Category, number> = {
  food: 60,
  cafe: 40,
  viewpoint: 30,
  nature: 90,
  water: 75,
  culture: 75,
  shopping: 60,
  activity: 120,
  transport: 15,
  stay: 0,
  other: 45,
};

// ───────────────────────── Geo ─────────────────────────

export interface LatLng {
  lat: number;
  lng: number;
}

// ───────────────────────── Opening hours ─────────────────────────

export interface HoursInterval {
  /** Minutes from midnight. */
  open: number;
  /** Minutes from midnight; may exceed 1440 when closing after midnight. */
  close: number;
}

/**
 * Index 0 = Sunday … 6 = Saturday (same as Date.getDay()).
 * An empty array for a weekday means closed all day.
 * `[{ open: 0, close: 1440 }]` means open 24 h.
 */
export type WeeklyHours = [
  HoursInterval[],
  HoursInterval[],
  HoursInterval[],
  HoursInterval[],
  HoursInterval[],
  HoursInterval[],
  HoursInterval[],
];

// ───────────────────────── Place ─────────────────────────

/** How trustworthy a picture is as "this place": a real photo of it, a photo taken near it, or an aerial view of the spot. */
export type PhotoKind = 'photo' | 'nearby' | 'aerial';
export type PhotoSourceId = 'wikidata' | 'wikipedia' | 'commons' | 'openverse' | 'esri' | 'google';
/** Per-photo provenance, parallel to `photos[]`. Authors and licences must be displayed with Commons / Openverse images. */
export interface PhotoMeta {
  url: string;
  kind: PhotoKind;
  source: PhotoSourceId;
  /** Author (plain text). */
  credit?: string;
  /** Short licence name, e.g. "CC BY-SA 4.0". */
  license?: string;
  /** Page with the attribution (Commons file page, Openverse landing page). */
  creditUrl?: string;
  /** Aerial only: where the place lies inside the image, percent from the left / top (CSS object-position and pin). */
  focus?: { x: number; y: number };
}

export type CoordsSource = 'export' | 'url' | 'lookup' | 'none';
export type CategorySource = 'guess' | 'provider' | 'manual';

export interface Place {
  /** Stable id: `cid:<cid>` | `ftid:<ftid>` | `ll:<lat>,<lng>` | `gp:<googlePlaceId>`. */
  id: string;
  name: string;
  address?: string;
  /** ISO 3166-1 alpha-2, upper case. */
  countryCode?: string;
  city?: string;
  region?: string;
  /** null while unresolved (exported without coordinates and not yet looked up). */
  coords: LatLng | null;
  coordsSource: CoordsSource;
  cid?: string;
  ftid?: string;
  googlePlaceId?: string;
  /** Outbound link, already normalised (never the raw exported URL). */
  mapsUrl: string;
  /** ISO timestamp from the export. */
  savedAt?: string;
  category: Category;
  categorySource: CategorySource;
  mustSee: boolean;
  source: 'import' | 'discover';
  /** undefined = not fetched yet; null = provider has no hours. */
  hours?: WeeklyHours | null;
  /** `google` when `hours` came from Google Places (session-only: never written to files, links or storage). */
  hoursSource?: 'google';
  /** Typical visit length in minutes from the provider, if known. */
  visitMinutes?: number;
  rating?: number;
  ratingCount?: number;
  /** 0 (free) … 4 (very expensive). */
  priceLevel?: number;
  /** Photo references resolvable through the worker: `/api/photo/<ref>`. */
  photos?: string[];
  /** Official website (http/https only), from enrichment. */
  website?: string;
  /** Wikipedia article tag, `<lang>:<title>`. */
  wikipedia?: string;
  /** Wikidata item id (`Q123`). */
  wikidata?: string;
  /** Commons file page URLs for the photos, same order. */
  photoCredits?: string[];
  /** 0..100 prominence from open data (Wikidata sitelinks, Nominatim importance); picks a day's cover photo. */
  popularity?: number;
  /** Names of the Google Maps lists the place is on: "Starred", a Takeout CSV's file name, "Labelled: Home". Session data. */
  lists?: string[];
  /** The user's own note / comment on the place from a Takeout CSV (untrusted text: show with dir="auto", never as HTML). */
  note?: string;
  /** Provenance of `photos[]` (same order); absent = real photos from Wikidata / Wikipedia. */
  photoMeta?: PhotoMeta[];
}

// ───────────────────────── Trip setup ─────────────────────────

export type Pace = 'relaxed' | 'balanced' | 'packed';

/** Multiplier applied to dwell time per pace. */
export const PACE_DWELL: Record<Pace, number> = { relaxed: 1.3, balanced: 1, packed: 0.75 };

export interface TaxiTariff {
  /** All amounts in the user's currency. */
  base: number;
  perKm: number;
  perMin: number;
  minimum: number;
}

export interface Settings {
  days: number;
  /** YYYY-MM-DD, local date of day 1. */
  startDate: string;
  /** Minutes from midnight. */
  leaveTime: number;
  /** Minutes from midnight. */
  backBy: number;
  /** Legs whose walking time is <= this are walked, longer ones are driven. */
  walkLimitMin: number;
  pace: Pace;
  mealBreaks: boolean;
  /** Total transport budget in `currency`; null = no budget. */
  transportBudget: number | null;
  currency: string;
  /** Used to price driven legs. Resolved per country by the UI before calling the planner. */
  taxi: TaxiTariff;
}

export interface Stay {
  id: string;
  name: string;
  coords: LatLng;
  /**
   * 0-based index of the first night spent here. The first stay must have fromNight = 0.
   * Day d starts at the stay of night d-1 (day 0 starts at the stay of night 0)
   * and ends at the stay of night d (the last day ends where it started).
   */
  fromNight: number;
  /** Set when the stay was created from a saved place ("Stay here"). */
  placeId?: string;
}

// ───────────────────────── Travel ─────────────────────────

export type Mode = 'walk' | 'drive';

/**
 * Square matrices indexed by position in `ids`.
 * `ids` holds place ids and stay node ids (`stayNodeId(stay.id)`).
 * A missing pair is encoded as Infinity.
 */
export interface TravelMatrix {
  ids: string[];
  walkSec: number[][];
  driveSec: number[][];
  walkM: number[][];
  driveM: number[][];
}

export const stayNodeId = (stayId: string): string => `stay:${stayId}`;

// ───────────────────────── Planner I/O ─────────────────────────

export interface PlannerPlace {
  id: string;
  coords: LatLng;
  category: Category;
  mustSee: boolean;
  /** Base visit minutes before pace multiplier and manual overrides. */
  visitMinutes: number;
  hours?: WeeklyHours | null;
}

/** The user-editable shape of a day: just an ordered list of place ids. */
export interface DayAssignment {
  placeIds: string[];
  locked: boolean;
}

export interface PlanInput {
  places: PlannerPlace[];
  stays: Stay[];
  settings: Settings;
  travel: TravelMatrix;
  /** Existing assignments; days with locked = true are kept verbatim. May be shorter than settings.days. */
  previous?: DayAssignment[];
  /** Manual dwell overrides in minutes (already final, pace not applied), keyed by place id. */
  dwellOverrides?: Record<string, number>;
  /** Place ids that must stay in the leftover bucket (e.g. just added from Discover). Optional. */
  hold?: string[];
  /**
   * Optional taxi tariff per trip day (index = day; the tariff of the country of that day's start stay). A driven leg
   * of day d is priced with `taxiByDay[d]`; days without an entry (and an absent array) use `settings.taxi`.
   */
  taxiByDay?: TaxiTariff[];
}

export interface Leg {
  fromId: string;
  toId: string;
  mode: Mode;
  durationSec: number;
  distanceM: number;
  /** In settings.currency; 0 for walked legs. */
  cost: number;
}

export type StopWarning =
  | { kind: 'before-open'; waitMin: number; opensAt: number }
  | { kind: 'cut-short'; lostMin: number; closesAt: number }
  | { kind: 'closed' }
  | { kind: 'closed-today' };

export interface Stop {
  placeId: string;
  /** Leg that arrives at this stop. */
  legIn: Leg;
  arrive: number;
  depart: number;
  dwellMin: number;
  warnings: StopWarning[];
}

export interface MealBreak {
  kind: 'lunch' | 'dinner';
  /** Break happens after stops[afterStop]; -1 = before the first stop. */
  afterStop: number;
  start: number;
  durationMin: number;
}

export interface Day {
  index: number;
  /** YYYY-MM-DD. */
  date: string;
  startStayId: string;
  endStayId: string;
  leave: number;
  back: number;
  /** Minutes past settings.backBy; 0 when on time. */
  lateMin: number;
  stops: Stop[];
  /** Leg from the last stop (or the start stay) to the end stay. */
  legBack: Leg;
  meals: MealBreak[];
  walkSec: number;
  driveSec: number;
  walkM: number;
  driveM: number;
  cost: number;
  locked: boolean;
}

export interface PlanResult {
  assignments: DayAssignment[];
  days: Day[];
  /** Place ids that did not fit (the "Later / didn't fit" bucket), in a stable order. */
  leftover: string[];
  /** Subset of leftover that is must-see. */
  unfitMustSees: string[];
  totals: {
    stops: number;
    walkLegs: number;
    driveLegs: number;
    walkSec: number;
    driveSec: number;
    cost: number;
    overBudget: boolean;
  };
}

/** Context needed to turn assignments into timed days without re-planning. */
export type ScheduleInput = Omit<PlanInput, 'previous' | 'hold'>;

// ───────────────────────── Helpers ─────────────────────────

const R = 6371008.8;
const rad = (d: number): number => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversineM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** "HH:MM" for minutes from midnight (wraps past 24 h). */
export function fmtTime(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Time of day for display: "HH:MM", with " +1" (next day) / " +2" once the time passes midnight. */
export function fmtClock(min: number): string {
  const days = Math.floor(Math.round(min) / 1440);
  return days > 0 ? `${fmtTime(min)} +${days}` : fmtTime(min);
}

/** Stay active on night `night` (0-based). */
export function stayForNight(stays: Stay[], night: number): Stay | undefined {
  let best: Stay | undefined;
  for (const s of stays) {
    if (s.fromNight <= night && (!best || s.fromNight > best.fromNight)) best = s;
  }
  return best ?? stays[0];
}

/** Outbound Google Maps link per product rules. */
export function mapsUrlFor(p: { cid?: string; coords: LatLng | null; name?: string }): string {
  if (p.cid) return `https://www.google.com/maps?cid=${p.cid}`;
  if (p.coords) {
    return `https://www.google.com/maps/search/?api=1&query=${p.coords.lat},${p.coords.lng}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.name ?? '')}`;
}

export * from './api';
