import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUSY_WINDOW_MS, noteInteraction, resetInteraction, userBusy } from './interaction';

const doc = (active: unknown) => vi.stubGlobal('document', { activeElement: active, body: { tag: 'body' }, addEventListener: () => undefined });
afterEach(() => {
  vi.unstubAllGlobals();
  resetInteraction();
});

describe('userBusy', () => {
  it('needs a focused control inside the plan panel or board AND a recent input', () => {
    const inPlan = { closest: (sel: string) => (sel.includes('#panel') ? {} : null) };
    doc(inPlan);
    expect(userBusy(10_000)).toBe(false); // never interacted
    noteInteraction(10_000);
    expect(userBusy(10_000 + BUSY_WINDOW_MS - 1)).toBe(true);
    expect(userBusy(10_000 + BUSY_WINDOW_MS + 1)).toBe(false);
  });
  it('focus on the page body or outside the plan is not busy', () => {
    noteInteraction(10_000);
    doc({ tag: 'body' });
    const body = (globalThis as unknown as { document: { body: unknown } }).document.body;
    doc(body);
    expect(userBusy(10_100)).toBe(false);
    doc({ closest: () => null });
    expect(userBusy(10_100)).toBe(false);
    doc(null);
    expect(userBusy(10_100)).toBe(false);
  });
  it('without a document (tests, workers) it is never busy', () => {
    expect(userBusy()).toBe(false);
  });
});
