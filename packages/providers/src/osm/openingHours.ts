/**
 * Parser for the commonly used subset of the OSM `opening_hours` syntax -> WeeklyHours.
 *
 * Supported: 24/7, day lists/ranges (incl. wrap Fr-Mo), several time ranges, off/closed, past-midnight ranges,
 * open end (10:00+ -> 24:00), rule override by later `;` rules, `,`-additive rules, comments, sunrise/sunset
 * approximations, bare times (= every day). PH/SH/easter/single dates (Dec 25) and Su[1]-style nth weekdays are
 * exceptions and ignored. Month ranges, week numbers, years, variable offsets, "unknown" and anything unrecognised
 * make the WHOLE string null (we would rather show no hours than wrong ones). Never throws.
 */
import type { HoursInterval, WeeklyHours } from '@detour/shared';

const DAY_INDEX: Record<string, number> = { su: 0, mo: 1, tu: 2, we: 3, th: 4, fr: 5, sa: 6 };
/** Monday-first order used for ranges and wrap-around. */
const ORDER = [1, 2, 3, 4, 5, 6, 0];

const DAY_ALIASES: Record<string, string> = {
  mo: 'mo', mon: 'mo', monday: 'mo',
  tu: 'tu', tue: 'tu', tues: 'tu', tuesday: 'tu',
  we: 'we', wed: 'we', weds: 'we', wednesday: 'we',
  th: 'th', thu: 'th', thur: 'th', thurs: 'th', thursday: 'th',
  fr: 'fr', fri: 'fr', friday: 'fr',
  sa: 'sa', sat: 'sa', saturday: 'sa',
  su: 'su', sun: 'su', sunday: 'su',
};

const SPECIAL_TIMES: Record<string, number> = { dawn: 330, sunrise: 360, sunset: 1080, dusk: 1110 };

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const MONTH_RE = new RegExp(`\\b${MONTH}`, 'i');
const SINGLE_DATES_RE = new RegExp(`^(?:${MONTH}\\s*\\d{1,2}(?:-\\d{1,2})?(?:,|\\s|$))+`, 'i');

class Unsupported extends Error {}

const emptyWeek = (): WeeklyHours => [[], [], [], [], [], [], []];

function mergeIntervals(list: HoursInterval[]): HoursInterval[] {
  const sorted = [...list].sort((a, b) => a.open - b.open || a.close - b.close);
  const out: HoursInterval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.open <= last.close) last.close = Math.max(last.close, iv.close);
    else out.push({ ...iv });
  }
  return out;
}

/** "9", "09:30", "9am", "5:30pm", sunrise... -> minutes, or null. */
function parseTime(tok: string): number | null {
  const sp = SPECIAL_TIMES[tok];
  if (sp !== undefined) return sp;
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(tok);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (min > 59) return null;
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
  }
  if (h > 48 || (h === 48 && min > 0)) return null;
  return h * 60 + min;
}

function parseSpans(part: string): HoursInterval[] | 'off' | 'unknown' {
  if (part === 'off' || part === 'closed') return 'off';
  if (part === 'unknown') return 'unknown';
  if (part === 'open' || part === '24/7') return [{ open: 0, close: 1440 }];
  const spans: HoursInterval[] = [];
  const tokens = part.split(/[,\s]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] ?? '';
    if (tok === 'open' && i === tokens.length - 1 && spans.length > 0) continue; // "10:00-12:00 open"
    const plus = /^(.+)\+$/.exec(tok);
    if (plus) {
      const s = parseTime(plus[1] ?? '');
      if (s === null) throw new Unsupported();
      spans.push({ open: s, close: Math.max(1440, s) });
      continue;
    }
    const range = /^([a-z0-9:]+)-([a-z0-9:]+)$/.exec(tok.replace(/\/\d+$/, ''));
    if (!range) throw new Unsupported();
    const s = parseTime(range[1] ?? '');
    let e = parseTime(range[2] ?? '');
    if (s === null || e === null || s > 1440) throw new Unsupported();
    if (s === 0 && e === 0) e = 1440;
    else if (e <= s) e += 1440;
    spans.push({ open: s, close: e });
  }
  if (spans.length === 0) throw new Unsupported();
  return spans;
}

/** Day selector tokens (already split) -> set of weekday indexes; null = nothing but PH/SH/nth (exception). */
function parseDays(sel: string[]): number[] | null | 'all' {
  if (sel.length === 0) return 'all';
  const days = new Set<number>();
  for (const tok of sel) {
    for (const piece of tok.replace(/:$/, '').split(',')) {
      if (!piece) continue;
      if (piece === 'ph' || piece === 'sh') {
        continue;
      }
      const m = /^([a-z]+)(\[[^\]]*\])?(?:-([a-z]+)(\[[^\]]*\])?)?$/.exec(piece);
      if (!m) throw new Unsupported();
      const aKey = DAY_ALIASES[m[1] ?? ''];
      const a = aKey === undefined ? undefined : DAY_INDEX[aKey];
      if (a === undefined) throw new Unsupported();
      if (m[2] || m[4]) {
        // "Su[1]" applies to some weeks only: exception
        continue;
      }
      if (m[3] === undefined) {
        days.add(a);
        continue;
      }
      const bKey = DAY_ALIASES[m[3]];
      const b = bKey === undefined ? undefined : DAY_INDEX[bKey];
      if (b === undefined) throw new Unsupported();
      let i = ORDER.indexOf(a);
      for (let n = 0; n < 7; n++) {
        const d = ORDER[i % 7] as number;
        days.add(d);
        if (d === b) break;
        i++;
      }
    }
  }
  if (days.size === 0) return null; // only PH/SH/nth-weekday selectors: an exception
  return [...days];
}

/** Rule string -> list of rule texts with additive flag. */
function splitRules(s: string): { text: string; additive: boolean }[] {
  const out: { text: string; additive: boolean }[] = [];
  for (const rule of s.split(';')) {
    const parts = rule.split(/(?<=[\d+]|\boff|\bclosed)\s*,\s*(?=(?:mo|tu|we|th|fr|sa|su|ph|sh)[a-z]*\b)/i);
    parts.forEach((p, i) => {
      const t = p.trim();
      if (t) out.push({ text: t, additive: i > 0 });
    });
  }
  return out;
}

function normalise(raw: string): string {
  return raw
    .replace(/"[^"]*"/g, ' ') // comments
    .replace(/[‐-―−]/g, '-')
    .replace(/[ \t\r\n]+/g, ' ')
    .replace(/(\d)\.(\d{2})(?!\d)/g, '$1:$2')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s*\+(?=\s|,|$)/g, '+')
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function parseOpeningHours(raw: string | null | undefined): WeeklyHours | null {
  if (typeof raw !== 'string') return null;
  try {
    if (raw.length > 600) return null;
    const s = normalise(raw);
    if (!s || s.includes('||')) return null;
    const week = emptyWeek();
    let applied = false;

    for (const { text, additive } of splitRules(s)) {
      // Date based rules.
      if (/^easter\b/.test(text)) continue;
      if (/\bweek\b/.test(text) || /\b(?:19|20)\d{2}\b/.test(text) || /\beaster\b/.test(text)) throw new Unsupported();
      if (MONTH_RE.test(text)) {
        const m = SINGLE_DATES_RE.exec(text);
        // single dates are exceptions; "Apr-Oct ..." or "Dec 24-Jan 2" change normal weekdays
        if (m && !new RegExp(`^[-\\s]*${MONTH}`, 'i').test(text.slice(m[0].length))) continue;
        throw new Unsupported();
      }

      const tokens = text.split(' ');
      let k = 0;
      while (k < tokens.length) {
        const tok = (tokens[k] ?? '').replace(/:$/, '');
        const pieces = tok.split(',');
        const allDay = pieces.every((p) => /^(?:ph|sh|[a-z]+(?:\[[^\]]*\])?(?:-[a-z]+(?:\[[^\]]*\])?)?)$/.test(p) && (p === 'ph' || p === 'sh' || DAY_ALIASES[p.replace(/\[.*$/, '').split('-')[0] ?? ''] !== undefined));
        if (!allDay) break;
        k++;
      }
      const days = parseDays(tokens.slice(0, k));
      const timePart = tokens.slice(k).join(' ');
      if (!timePart) throw new Unsupported();
      const spans = parseSpans(timePart);
      if (spans === 'unknown') throw new Unsupported();
      if (days === null) continue; // PH / SH / nth-weekday only: exception
      const target = days === 'all' ? [0, 1, 2, 3, 4, 5, 6] : days;
      for (const d of target) {
        const cur = week[d] as HoursInterval[];
        week[d] = (spans === 'off' ? [] : additive ? mergeIntervals([...cur, ...spans]) : mergeIntervals(spans)) as HoursInterval[];
      }
      applied = true;
    }
    if (!applied || week.every((d) => d.length === 0)) return null;
    return week;
  } catch {
    return null;
  }
}
