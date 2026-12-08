import { OsrmRouting } from '@detour/providers';
import { describe, expect, it } from 'vitest';
import { TravelStore } from './travel';

// Opt-in: LIVE=1 npx vitest run apps/web/src/engine/live
describe.skipIf(process.env.LIVE !== '1')('live OSRM through TravelStore', () => {
  it('returns finite walk and drive seconds for 4 points in a real city', async () => {
    const nodes = [
      { id: 'a', coords: { lat: 48.8584, lng: 2.2945 } },
      { id: 'b', coords: { lat: 48.8606, lng: 2.3376 } },
      { id: 'c', coords: { lat: 48.853, lng: 2.3499 } },
      { id: 'd', coords: { lat: 48.8867, lng: 2.3431 } },
    ];
    const ts = new TravelStore({ routing: new OsrmRouting() });
    const est = ts.estimate(nodes);
    const res = await ts.refine(nodes);
    const out = { estimate: { walk: est.walkSec[0]![1], drive: est.driveSec[0]![1] }, real: { walk: res.matrix.walkSec[0]![1], drive: res.matrix.driveSec[0]![1], walkM: res.matrix.walkM[0]![1], driveM: res.matrix.driveM[0]![1] }, added: res.added, complete: res.complete };
    console.log('LIVE', JSON.stringify(out));
    expect(res.complete).toBe(true);
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 4; j++) {
        if (i === j) continue;
        expect(Number.isFinite(res.matrix.walkSec[i]![j])).toBe(true);
        expect(Number.isFinite(res.matrix.driveSec[i]![j])).toBe(true);
      }
    }
    expect(ts.isReal('a', 'd')).toBe(true);
  }, 60_000);
});
