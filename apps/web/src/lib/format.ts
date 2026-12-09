/** Symbol of a currency ("$", "€", "TL"); falls back to the ISO code. */
export function currencySymbol(currency: string, locale?: string): string {
  try {
    const part = new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0)
      .find((p) => p.type === 'currency');
    return part?.value ?? currency;
  } catch {
    return currency;
  }
}

/** "HH:MM" -> minutes from midnight, null when not a time. */
export function parseTime(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(v);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

export type WindowNote = 'next-day' | 'min' | null;

/**
 * Fit the day window: the back-by clock time at or before the leave time means "next day"
 * (+1440), and the window is at least 1 h (so never empty) and at most 24 h.
 */
export function fitWindow(leave: number, backByRaw: number): { backBy: number; note: WindowNote } {
  const clock = ((Math.round(backByRaw) % 1440) + 1440) % 1440;
  let backBy = clock <= leave ? clock + 1440 : clock;
  let note: WindowNote = backBy >= 1440 ? 'next-day' : null;
  if (backBy - leave < 60) {
    backBy = leave + 60;
    note = 'min';
  }
  if (backBy - leave > 1440) backBy = leave + 1440;
  return { backBy, note };
}
