import type { Place } from '@detour/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { place } from '../engine/testkit';
import { useStore } from '../state/store';
import { getEnricher } from './enrichRuntime';
import { batchSettled, detailsFinal } from './photoBatch';

const p: Place = place('a', 40, 10, { countryCode: 'AA', city: 'Testville' });

beforeEach(() => {
  vi.useFakeTimers();
  useStore.getState().startOver();
  useStore.setState({ places: [p], countries: { AA: true }, cities: { 'AA|Testville': true }, lookups: { on: true, forcedOff: false, ack: true } });
  getEnricher().resume();
});
afterEach(() => {
  getEnricher().resume();
  vi.useRealTimers();
});

describe('photo batch wait', () => {
  it('waits while the enricher is expected to cover the place', () => {
    expect(batchSettled(p)).not.toBeNull();
  });

  it('paused enricher: nothing is pending (the card goes on by itself); a pause during the wait releases it', async () => {
    const w = batchSettled(p)!;
    getEnricher().pause();
    await expect(w).resolves.toMatchObject({ id: 'a' });
    expect(batchSettled(p)).toBeNull();
  });

  it('no polling timer is left behind when the store resolves the wait (or the enricher status does)', async () => {
    const w = batchSettled(p)!;
    useStore.setState({ lookups: { on: false, forcedOff: false, ack: true } });
    await expect(w).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    useStore.setState({ lookups: { on: true, forcedOff: false, ack: true } });
    const w2 = batchSettled(p)!;
    useStore.setState({ enrich: { a: { details: 'done' } } as never });
    await expect(w2).resolves.toMatchObject({ id: 'a' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('detailsFinal: only for done / none or places the enricher never covers', () => {
    expect(detailsFinal(p)).toBe(false);
    useStore.setState({ enrich: { a: { details: 'error' } } as never });
    expect(detailsFinal(p)).toBe(false);
    useStore.setState({ enrich: { a: { details: 'none' } } as never });
    expect(detailsFinal(p)).toBe(true);
    expect(detailsFinal({ ...p, id: 'zz', source: 'discover' })).toBe(true);
  });
});
