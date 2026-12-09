/**
 * iCalendar (RFC 5545) file of the itinerary: one event per stop, plus (optionally) an all-day "Detour - Day N" event.
 * Times are FLOATING local times (no TZID, no Z): the event is at 14:30 wherever the calendar is opened, which is what
 * a trip plan means. Stops past midnight roll onto the next date. Google-derived content never gets here (see model.ts).
 * Rules followed: CRLF line ends (3.1), lines folded at 75 OCTETS without splitting a UTF-8 character (3.1), TEXT
 * escaping of backslash, semicolon, comma and newline (3.3.11), a stable UID per event, PRODID, DTSTAMP in UTC.
 */
import type { Itinerary, ItStop } from './model';

export const PRODID = '-//Detour//Trip planner//EN';
const enc = new TextEncoder();

/** RFC 5545 3.3.11 TEXT escaping. CR is dropped, LF becomes \n. */
export function escapeText(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

/** Fold one content line at 75 octets: continuation lines start with one space (counted in their 75). */
export function foldLine(line: string): string {
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (bytes + n > limit) {
      out.push(cur);
      cur = ' ';
      bytes = 1;
      limit = 75;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n');
}

const p2 = (n: number): string => String(n).padStart(2, '0');

/** `date` (YYYY-MM-DD) + minutes from midnight (may exceed 1440) -> "YYYYMMDDTHHMMSS". */
export function floating(date: string, minutes: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d, 0, 0, 0) + Math.round(minutes) * 60_000);
  return `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}T${p2(t.getUTCHours())}${p2(t.getUTCMinutes())}00`;
}
export function dateOnly(date: string, plusDays = 0): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + plusDays));
  return `${t.getUTCFullYear()}${p2(t.getUTCMonth() + 1)}${p2(t.getUTCDate())}`;
}
const stamp = (now: Date): string => `${now.getUTCFullYear()}${p2(now.getUTCMonth() + 1)}${p2(now.getUTCDate())}T${p2(now.getUTCHours())}${p2(now.getUTCMinutes())}${p2(now.getUTCSeconds())}Z`;

/** FNV-1a, 32 bit, hex: stable and short; the UID also carries the date and the position. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (const b of enc.encode(s)) h = Math.imul(h ^ b, 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

const coordText = (c: { lat: number; lng: number }): string => `${Number(c.lat.toFixed(6))},${Number(c.lng.toFixed(6))}`;

function describe(s: ItStop): string {
  const lines = [`Type: ${s.typeLabel}`, `Time spent: ${s.dwellText}`];
  if (s.legText) lines.push(`Travel from ${s.fromName || 'previous stop'}: ${s.legText}`);
  if (s.mapsUrl) lines.push(`Google Maps: ${s.mapsUrl}`);
  return lines.join('\n');
}

export interface IcsOptions {
  /** All-day "Detour - Day N" event per day (default true). */
  dayEvents?: boolean;
  now?: Date;
}

export function buildIcs(it: Itinerary, opt: IcsOptions = {}): string {
  const now = stamp(opt.now ?? new Date());
  const L: string[] = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODID}`, 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeText(it.title)}`];
  for (const day of it.days) {
    if (opt.dayEvents !== false) {
      L.push(
        'BEGIN:VEVENT',
        `UID:detour-${hash(`${it.startDate}|day|${day.index}`)}-${day.date}-day${day.index + 1}@detour`,
        `DTSTAMP:${now}`,
        `DTSTART;VALUE=DATE:${dateOnly(day.date)}`,
        `DTEND;VALUE=DATE:${dateOnly(day.date, 1)}`,
        `SUMMARY:${escapeText(`Detour — Day ${day.index + 1}`)}`,
        `DESCRIPTION:${escapeText(`${day.dateLabel}\n${day.summary}\nOut ${day.leaveText}, back ${day.backText}`)}`,
        'TRANSP:TRANSPARENT',
        'END:VEVENT',
      );
    }
    day.stops.forEach((s, i) => {
      L.push(
        'BEGIN:VEVENT',
        `UID:detour-${hash(s.placeId)}-${day.date}-d${day.index + 1}s${i + 1}@detour`,
        `DTSTAMP:${now}`,
        `DTSTART:${floating(day.date, s.arrive)}`,
        `DTEND:${floating(day.date, Math.max(s.depart, s.arrive))}`,
        `SUMMARY:${escapeText(s.name)}`,
        `LOCATION:${escapeText(s.address || coordText(s.coords))}`,
        `DESCRIPTION:${escapeText(describe(s))}`,
        `GEO:${Number(s.coords.lat.toFixed(6))};${Number(s.coords.lng.toFixed(6))}`,
        'END:VEVENT',
      );
    });
  }
  L.push('END:VCALENDAR');
  return L.map(foldLine).join('\r\n') + '\r\n';
}

/** `detour-<city>-<start>.ics` (same naming as the trip file). */
export const icsFileName = (it: Pick<Itinerary, 'city' | 'startDate'>): string => {
  const slug = it.city
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `detour-${slug || 'trip'}-${/^\d{4}-\d{2}-\d{2}$/.test(it.startDate) ? it.startDate : 'trip'}.ics`;
};

/** Blob + `<a download>`: created in the browser, never uploaded. */
export function downloadText(text: string, name: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
