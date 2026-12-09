import { create } from 'zustand';

/** The phone's bottom sheet: three stops. */
export type SheetStop = 'peek' | 'half' | 'full';
export const STOPS: readonly SheetStop[] = ['peek', 'half', 'full'];

export const nextStop = (s: SheetStop): SheetStop => STOPS[(STOPS.indexOf(s) + 1) % STOPS.length]!;
export const STOP_LABEL: Record<SheetStop, string> = { peek: 'small', half: 'half height', full: 'full height' };

/** Fraction of the usable height (below the top bar) each stop takes, used to snap a drag. */
export const STOP_FRACTION: Record<SheetStop, number> = { peek: 0.12, half: 0.56, full: 1 };

/** The stop a drag ended at: the nearest one, nudged by the release velocity (px/ms, negative = upwards). */
export function snapStop(fraction: number, velocity = 0): SheetStop {
  const f = Math.max(0, Math.min(1, fraction - velocity * 0.25));
  let best: SheetStop = 'half';
  let bd = Infinity;
  for (const s of STOPS) {
    const d = Math.abs(STOP_FRACTION[s] - f);
    if (d < bd) {
      bd = d;
      best = s;
    }
  }
  return best;
}

interface SheetState {
  stop: SheetStop;
  /** The stop to go back to when the place detail card is closed. */
  before: SheetStop;
  /** Place shown in the compact detail card above the sheet (phone: replaces the map popup). */
  detail: string | null;
  setStop(s: SheetStop): void;
  openDetail(id: string): void;
  closeDetail(): void;
}

export const useSheet = create<SheetState>()((set, get) => ({
  stop: 'half',
  before: 'half',
  detail: null,
  setStop: (stop) => set({ stop }),
  // the card sits on top of the sheet, so the sheet gets small: the map (and the pin) stay in sight
  openDetail: (id) => {
    const s = get();
    set({ detail: id, ...(s.detail === null ? { before: s.stop === 'peek' ? 'half' : s.stop } : {}), stop: 'peek' });
  },
  closeDetail: () => {
    const s = get();
    if (s.detail === null) return;
    set({ detail: null, stop: s.before });
  },
}));

// the stop is a body attribute: the phone rules in styles/app.css size the panel and the map from it
if (typeof document !== 'undefined') {
  const sync = (stop: SheetStop): void => void (document.body.dataset.sheet = stop);
  sync(useSheet.getState().stop);
  useSheet.subscribe((s, p) => s.stop !== p.stop && sync(s.stop));
}
