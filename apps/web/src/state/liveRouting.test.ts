import fs from 'node:fs';
import path from 'node:path';
import { FallbackRouting, MemoryCache, ProviderError, ValhallaRouting } from '@detour/providers';
import type { RoutingProvider } from '@detour/providers';
import type { Place } from '@detour/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createTripEngine } from '../engine';
import { setEngine } from './engine';
import { useStore } from './store';
import { resetTripRuntime } from './tripSlice';

// Opt-in measurement against the real public Valhalla (OSRM forced down): LIVE=1 npx vitest run apps/web/src/state/liveRouting
const FIXTURE = path.resolve(process.cwd(), 'fixtures/Saved Places.json');
const run = process.env.LIVE === '1' && fs.existsSync(FIXTURE);
const stats = { total: 0, withCoords: 0, recoveredFromUrl: 0, unresolved: 0, duplicatesRemoved: 0, missingCountry: 0, skipped: 0 };

describe.skipIf(!run)('live: 40 country-wide places with OSRM down', () => {
  afterEach(() => {
    resetTripRuntime();
    setEngine(null);
  });
  it('plan legs become real', async () => {
    const raw = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) as { features: Array<{ geometry: { coordinates: [number, number] }; properties: { location?: { country_code?: string } } }> };
    const tr = raw.features.filter((f) => f.properties.location?.country_code === 'TR' && f.geometry.coordinates[0] !== 0);
    const step = Math.max(1, Math.floor(tr.length / 40));
    const places: Place[] = tr.filter((_, i) => i % step === 0).slice(0, 40).map((f, i) => ({
      id: `l${i}`,
      name: `Live ${i}`,
      coords: { lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] },
      coordsSource: 'export',
      mapsUrl: 'https://example.invalid/',
      category: 'culture',
      categorySource: 'guess',
      mustSee: false,
      source: 'import',
      countryCode: 'AA',
      city: 'X',
    }));
    let requests = 0;
    const counting: typeof fetch = (input, init) => {
      requests++;
      return fetch(input, init);
    };
    const down: RoutingProvider = {
      async matrix() {
        throw new ProviderError(502, 'upstream_error', 'down');
      },
      async route() {
        throw new ProviderError(502, 'upstream_error', 'down');
      },
      async pairs() {
        throw new ProviderError(502, 'upstream_error', 'down');
      },
    };
    const routing = new FallbackRouting([down, new ValhallaRouting({ fetch: counting })], { names: ['osrm', 'valhalla'] });
    setEngine(
      createTripEngine({
        routing,
        weather: { days: async () => [] },
        fx: { rates: async (b: string) => ({ base: b, rates: {} as Record<string, number> }) },
        cache: new MemoryCache(),
        travel: { backoffMs: 10 },
      }),
    );
    const t0 = Date.now();
    const log: string[] = [];
    const unsub = useStore.subscribe((s, p) => {
      if (s.travelReal !== p.travelReal || s.travelPartial !== p.travelPartial) {
        log.push(`${((Date.now() - t0) / 1000).toFixed(1)}s req=${requests} real=${s.travelReal} partial=${s.travelPartial}`);
      }
    });
    useStore.getState().startOver();
    useStore.getState().loadImport(places, [], stats);
    useStore.getState().toggleCountry('AA');
    useStore.getState().setStep('setup');
    const days = useStore.getState().settings.days;
    let firstReal = -1;
    let lastReq = 0;
    let lastAt = Date.now();
    let reqAtReal = 0;
    while (Date.now() - t0 < Number(process.env.LIVE_SECS ?? 300) * 1000) {
      await new Promise((r) => setTimeout(r, 250));
      if ((useStore.getState().travelReal || useStore.getState().travelPartial) && firstReal < 0) {
        firstReal = (Date.now() - t0) / 1000;
        reqAtReal = requests;
      }
      if (requests !== lastReq) [lastReq, lastAt] = [requests, Date.now()];
      if (firstReal >= 0 && Date.now() - lastAt > 10_000) break;
    }
    unsub();
    {
      const st = useStore.getState();
      const { legsOfPlan } = await import('../engine');
      const { getEngine } = await import('./engine');
      const bad = legsOfPlan(st.plan).filter((l) => !getEngine().travel.isRealLeg(l.fromId, l.toId, l.mode));
      console.log(`[live] unreal legs ${bad.length}/${legsOfPlan(st.plan).length}: ${bad.slice(0, 8).map((l) => `${l.fromId}>${l.toId}:${l.mode}`).join(' ')}; calls=${getEngine().travel.calls}`);
    }
    console.log(`[live] quiet after ${((lastAt - t0) / 1000).toFixed(1)} s; ${places.length} places, ${days} days: first legs real after ${firstReal} s (${reqAtReal} requests); at end ${requests} requests; timeline:\n${log.join('\n')}`);
    expect(firstReal).toBeGreaterThan(0);
  }, 320_000);
});
