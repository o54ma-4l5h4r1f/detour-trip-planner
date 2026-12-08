import type L from 'leaflet';
import { describe, expect, it } from 'vitest';
import { disposeMap, isMapAlive } from './mapRegistry';

describe('disposeMap', () => {
  it('stops animations, drops listeners, removes once, and marks the map dead', () => {
    const calls: string[] = [];
    const fake = {
      stop: () => calls.push('stop'),
      closePopup: () => calls.push('closePopup'),
      off: () => calls.push('off'),
      remove: () => calls.push('remove'),
    } as unknown as L.Map;
    expect(isMapAlive(fake)).toBe(true);
    disposeMap(fake);
    disposeMap(fake);
    expect(calls).toEqual(['stop', 'closePopup', 'off', 'remove']);
    expect(isMapAlive(fake)).toBe(false);
    expect((fake as unknown as { _animatingZoom: boolean })._animatingZoom).toBe(false);
    expect(isMapAlive(null)).toBe(false);
  });
});
