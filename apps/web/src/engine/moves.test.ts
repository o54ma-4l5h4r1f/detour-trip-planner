import { describe, expect, it } from 'vitest';
import { addToLeftover, movePlace, nudge, removePlace, resizeDays, setLocked } from './moves';
import type { Arrangement } from './moves';

const base = (): Arrangement => ({
  assignments: [
    { placeIds: ['a', 'b', 'c'], locked: false },
    { placeIds: ['d'], locked: true },
  ],
  leftover: ['x', 'y'],
});

describe('move helpers', () => {
  it('movePlace inserts before a target, appends otherwise, and moves across days', () => {
    expect(movePlace(base(), 'c', 0, 'a').assignments[0]!.placeIds).toEqual(['c', 'a', 'b']);
    expect(movePlace(base(), 'a', 1).assignments[1]!.placeIds).toEqual(['d', 'a']);
    expect(movePlace(base(), 'x', 0, 'b').assignments[0]!.placeIds).toEqual(['a', 'x', 'b', 'c']);
    expect(movePlace(base(), 'x', 0, 'b').leftover).toEqual(['y']);
    expect(movePlace(base(), 'a', 0, 'zzz').assignments[0]!.placeIds).toEqual(['b', 'c', 'a']);
  });
  it('move to leftover (-1) and invalid targets', () => {
    const m = movePlace(base(), 'b', -1);
    expect(m.assignments[0]!.placeIds).toEqual(['a', 'c']);
    expect(m.leftover).toEqual(['x', 'y', 'b']);
    expect(movePlace(base(), 'b', -1, 'y').leftover).toEqual(['x', 'b', 'y']);
    const b = base();
    expect(movePlace(b, 'b', 5)).toBe(b);
  });
  it('nudge swaps within a day and stops at the bounds', () => {
    expect(nudge(base(), 'a', 1).assignments[0]!.placeIds).toEqual(['b', 'a', 'c']);
    expect(nudge(base(), 'c', -1).assignments[0]!.placeIds).toEqual(['a', 'c', 'b']);
    const b = base();
    expect(nudge(b, 'a', -1)).toBe(b);
    expect(nudge(b, 'c', 1)).toBe(b);
    expect(nudge(b, 'x', 1)).toBe(b);
    expect(nudge(b, 'nope', 1)).toBe(b);
  });
  it('remove, addToLeftover, setLocked', () => {
    expect(removePlace(base(), 'a').assignments[0]!.placeIds).toEqual(['b', 'c']);
    expect(removePlace(base(), 'x').leftover).toEqual(['y']);
    expect(addToLeftover(base(), 'n').leftover).toEqual(['x', 'y', 'n']);
    const b = base();
    expect(addToLeftover(b, 'a')).toBe(b);
    expect(setLocked(base(), 0, true).assignments[0]!.locked).toBe(true);
    expect(setLocked(b, 9, true)).toBe(b);
  });
  it('resizeDays grows with empty days and shrinks into the leftover (locked or not)', () => {
    expect(resizeDays(base(), 3).assignments.length).toBe(3);
    const s = resizeDays(base(), 1);
    expect(s.assignments.length).toBe(1);
    expect(s.leftover).toEqual(['x', 'y', 'd']);
    expect(resizeDays(base(), 0).leftover).toEqual(['x', 'y', 'a', 'b', 'c', 'd']);
  });
  it('does not mutate its input', () => {
    const b = base();
    movePlace(b, 'a', 1);
    nudge(b, 'a', 1);
    expect(b).toEqual(base());
  });
});
