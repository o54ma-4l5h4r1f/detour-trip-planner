import { describe, expect, it } from 'vitest';
import { DND_IDLE, dndReducer, highlightClass, isSelfDrop, targetKey, type DndState } from './usePlaceDnd';

describe('place dnd reducer', () => {
  it('tracks drag start, hover highlight and cleanup', () => {
    let s: DndState = dndReducer(DND_IDLE, { type: 'start', id: 'p1' });
    expect(s).toEqual({ dragId: 'p1', over: null });
    s = dndReducer(s, { type: 'over', key: targetKey({ day: 1 }) });
    expect(s.over).toBe('1');
    // dragleave of another target must not clear the current highlight
    expect(dndReducer(s, { type: 'leave', key: '2' })).toBe(s);
    expect(dndReducer(s, { type: 'leave', key: '1' }).over).toBeNull();
    expect(dndReducer(s, { type: 'end' })).toEqual(DND_IDLE);
    expect(dndReducer(DND_IDLE, { type: 'end' })).toBe(DND_IDLE);
  });

  it('over is idempotent (dragover fires continuously)', () => {
    const s = dndReducer(DND_IDLE, { type: 'over', key: '0>x' });
    expect(dndReducer(s, { type: 'over', key: '0>x' })).toBe(s);
  });

  it('target keys, classes and self drops', () => {
    expect(targetKey({ day: -1 })).toBe('-1');
    expect(targetKey({ day: 2, beforeId: 'b' })).toBe('2>b');
    expect(highlightClass({ day: 2 })).toBe('over');
    expect(highlightClass({ day: 2, beforeId: 'b' })).toBe('ins');
    expect(isSelfDrop('b', { day: 2, beforeId: 'b' })).toBe(true);
    expect(isSelfDrop('a', { day: 2, beforeId: 'b' })).toBe(false);
    expect(isSelfDrop('a', { day: 2 })).toBe(false);
  });
});
