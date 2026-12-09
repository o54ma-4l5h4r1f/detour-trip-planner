/**
 * The user's choice about online place lookups, remembered for the browser session only (sessionStorage flags, never
 * part of the saved trip). `?enrich=off` in the URL forces lookups off and is remembered the same way.
 */
const ON_KEY = 'detour:lookups';
const ACK_KEY = 'detour:lookups-ack';

export interface LookupFlags {
  /** The switch in the Trip menu. */
  on: boolean;
  /** The link (?enrich=off) turned lookups off: the switch cannot turn them on. */
  forcedOff: boolean;
  /** The one-time notice in the Explore panel was answered. */
  ack: boolean;
}

export function forcedOff(search: string = typeof location === 'undefined' ? '' : location.search): boolean {
  let off = new URLSearchParams(search).get('enrich') === 'off';
  try {
    if (off) sessionStorage.setItem('detour:enrich', 'off');
    else off = sessionStorage.getItem('detour:enrich') === 'off';
  } catch {
    /* storage unavailable: the URL alone decides */
  }
  return off;
}

export function readLookupFlags(): LookupFlags {
  const flags: LookupFlags = { on: true, forcedOff: forcedOff(), ack: false };
  try {
    flags.on = sessionStorage.getItem(ON_KEY) !== 'off';
    flags.ack = sessionStorage.getItem(ACK_KEY) === '1';
  } catch {
    /* default: on, notice not yet answered */
  }
  return flags;
}

export function writeLookupFlags(f: Pick<LookupFlags, 'on' | 'ack'>): void {
  try {
    sessionStorage.setItem(ON_KEY, f.on ? 'on' : 'off');
    if (f.ack) sessionStorage.setItem(ACK_KEY, '1');
  } catch {
    /* storage unavailable: the choice lasts until reload */
  }
}
