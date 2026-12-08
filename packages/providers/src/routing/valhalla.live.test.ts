/**
 * Opt-in network test: `LIVE=1 npx vitest run packages/providers/src/routing/valhalla.live.test.ts`.
 * Hits the real public routers through FallbackRouting (OSRM first, Valhalla second).
 */
import { describe, expect, it } from 'vitest';
import { FallbackRouting } from './fallbackRouting';
import { OsrmRouting } from './osrm';
import { ValhallaRouting } from './valhalla';

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const LIVE = env.LIVE === '1';
const log = (...a: unknown[]): void => console.info('[live]', ...a);

const PARIS = [
  { id: 'eiffel', lat: 48.8584, lng: 2.2945 },
  { id: 'louvre', lat: 48.8606, lng: 2.3376 },
  { id: 'notredame', lat: 48.853, lng: 2.3499 },
  { id: 'sacrecoeur', lat: 48.8867, lng: 2.3431 },
  { id: 'orsay', lat: 48.86, lng: 2.3266 },
  { id: 'pantheon', lat: 48.8462, lng: 2.3464 },
];

describe.skipIf(!LIVE)('FallbackRouting (live)', () => {
  it(
    '6-point matrix and walking + driving routes in Paris',
    async () => {
      const f = new FallbackRouting([new OsrmRouting(), new ValhallaRouting()], {
        names: ['osrm', 'valhalla'],
        onSwitch: (n, p) => log('switch', p, '->', n),
      });
      let t = Date.now();
      const m = await f.matrix(PARIS);
      log('matrix ms', Date.now() - t, 'via', f.activeName);
      log('walk min row0', m.walkSec[0]!.map((s) => Math.round(s / 60)), 'drive min row0', m.driveSec[0]!.map((s) => Math.round(s / 60)));
      log('walk km row0', m.walkM[0]!.map((v) => +(v / 1000).toFixed(2)));
      expect(m.walkSec[0]![1]).toBeGreaterThan(600);
      expect(m.driveSec[0]![1]).toBeLessThan(m.walkSec[0]![1]!);
      t = Date.now();
      const w = await f.route('walk', [[48.8584, 2.2945], [48.8606, 2.3376], [48.853, 2.3499]]);
      log('walk route ms', Date.now() - t, 'via', f.activeName, Math.round(w.durationSec), 's', Math.round(w.distanceM), 'm', w.geometry.length, 'pts', w.legs);
      t = Date.now();
      const d = await f.route('drive', [[48.8584, 2.2945], [48.8606, 2.3376], [48.853, 2.3499]]);
      log('drive route ms', Date.now() - t, 'via', f.activeName, Math.round(d.durationSec), 's', Math.round(d.distanceM), 'm', d.geometry.length, 'pts', d.legs);
      expect(w.geometry.length).toBeGreaterThan(10);
      expect(w.legs).toHaveLength(2);
      expect(d.durationSec).toBeLessThan(w.durationSec);
    },
    180_000,
  );
});
