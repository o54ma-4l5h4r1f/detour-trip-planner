import { describe, expect, it } from 'vitest';
import { nextStop, snapStop } from './sheet';

describe('phone sheet stops', () => {
  it('cycles peek -> half -> full -> peek', () => {
    expect(nextStop('peek')).toBe('half');
    expect(nextStop('half')).toBe('full');
    expect(nextStop('full')).toBe('peek');
  });
  it('snaps a drag to the nearest stop, nudged by the fling velocity', () => {
    expect(snapStop(0.1)).toBe('peek');
    expect(snapStop(0.5)).toBe('half');
    expect(snapStop(0.9)).toBe('full');
    expect(snapStop(0.5, -1.2)).toBe('full'); // flung upwards
    expect(snapStop(0.5, 1.5)).toBe('peek'); // flung downwards
    expect(snapStop(2)).toBe('full');
  });
});
