import type { TripEngine } from '../engine/engine';

/** Latest FX rates by base currency (units of X per 1 base), filled once per session. */
const rates = new Map<string, Record<string, number>>();
export const knownRates = (base: string): Record<string, number> | undefined => rates.get(base);
/** Used by the default engine when live rates arrive. */
export const rememberRates = (base: string, r: Record<string, number>): void => void rates.set(base, r);

let engine: TripEngine | null = null;
let loading: Promise<void> | null = null;

/** The planner and the public data providers are a separate chunk: nothing on the Import screen needs them. */
export const engineReady = (): boolean => engine !== null;

/** Load the default engine (once). Resolves when `getEngine()` can be used. */
export function loadEngine(): Promise<void> {
  if (engine) return Promise.resolve();
  return (loading ??= import('./engineDefault').then((m) => {
    engine ??= m.createDefaultEngine();
  }));
}

/** Run `fn` now when the engine is there, else as soon as it has loaded. */
export function whenEngine(fn: () => void): void {
  if (engine) fn();
  else void loadEngine().then(fn, () => undefined);
}

/** The one engine of the app: load it first (`loadEngine`) unless a test injected one. */
export function getEngine(): TripEngine {
  if (!engine) throw new Error('The planner has not been loaded yet');
  return engine;
}

/** Tests: replace the engine (pass null to go back to the default). */
export function setEngine(e: TripEngine | null): void {
  engine = e;
  if (!e) loading = null;
  rates.clear();
}
