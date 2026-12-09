import { createFx, createWeather, FallbackRouting, OsrmRouting, ValhallaRouting } from '@detour/providers';
import { createTripEngine, SessionCache, type TripEngine } from '../engine';
import { rememberRates } from './engine';

export function createDefaultEngine(): TripEngine {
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
            rememberRates(base, r.rates);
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
