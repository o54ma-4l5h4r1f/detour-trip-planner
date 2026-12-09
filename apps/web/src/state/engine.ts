import { createFx, createWeather, FallbackRouting, OsrmRouting, ValhallaRouting } from '@detour/providers';
import { createTripEngine, SessionCache, type TripEngine } from '../engine';

/** Latest FX rates by base currency (units of X per 1 base), filled once per session. */
const rates = new Map<string, Record<string, number>>();
export const knownRates = (base: string): Record<string, number> | undefined => rates.get(base);

function createDefaultEngine(): TripEngine {
  const cache = new SessionCache({ name: 'engine' });
  const fx = createFx({ cache });
  const memo = new Map<string, ReturnType<typeof fx.rates>>();
  return createTripEngine({
    routing: new FallbackRouting([new OsrmRouting(), new ValhallaRouting()], { names: ['osrm', 'valhalla'] }),
    weather: createWeather({ cache }),
    fx: {
      // once per session and currency, success or failure
      rates: (base) => {
        let p = memo.get(base);
        if (!p) {
          p = fx.rates(base).then((r) => {
            rates.set(base, r.rates);
            return r;
          });
          memo.set(base, p);
        }
        return p;
      },
    },
    cache,
  });
}

let engine: TripEngine | null = null;

/** The one engine of the app (created lazily so tests can inject their own first). */
export function getEngine(): TripEngine {
  return (engine ??= createDefaultEngine());
}

/** Tests: replace the engine (pass null to go back to the default). */
export function setEngine(e: TripEngine | null): void {
  engine = e;
  rates.clear();
}
