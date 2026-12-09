/**
 * Printing: the print layout is a separate DOM (components/PrintItinerary) that exists only while the browser is about to
 * print (`beforeprint` .. `afterprint`, or from our own button), so it never clutters the app's DOM. `@media print` hides
 * the app and shows only it. Nothing is rendered or fetched until the user prints.
 */
import { flushSync } from 'react-dom';
import { useSyncExternalStore } from 'react';
import type { DayWeather } from '../../engine';
import { getEngine } from '../../state/engine';
import { useStore } from '../../state/store';

let printing = false;
let weather: Array<DayWeather | null> = [];
const subs = new Set<() => void>();
const set = (v: boolean): void => {
  if (printing === v) return;
  printing = v;
  for (const f of [...subs]) f();
};

export const isPrinting = (): boolean => printing;
export const printWeather = (): Array<DayWeather | null> => weather;
export const usePrinting = (): boolean => useSyncExternalStore((f) => (subs.add(f), () => subs.delete(f)), () => printing);

/** Last known weather lines for the print layout (the engine caches them, so this is quick after the plan was shown). */
async function loadWeather(): Promise<void> {
  const s = useStore.getState();
  try {
    weather = await getEngine().weather.forTrip(s.stays, s.settings.startDate, s.settings.days);
  } catch {
    weather = [];
  }
}

/** The "Print / save as PDF" action. Resolves once the print dialog was opened. */
export async function requestPrint(): Promise<void> {
  if (!useStore.getState().plan) return;
  await loadWeather();
  flushSync(() => set(true));
  window.print();
}

let wired = false;
/** Ctrl+P / the browser's own print command also gets the layout. */
export function wirePrint(): void {
  if (wired || typeof window === 'undefined') return;
  wired = true;
  window.addEventListener('beforeprint', () => {
    if (useStore.getState().plan) flushSync(() => set(true));
  });
  window.addEventListener('afterprint', () => set(false));
}
