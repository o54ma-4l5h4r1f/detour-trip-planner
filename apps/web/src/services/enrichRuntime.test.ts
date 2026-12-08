import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enrichDisabled } from './enrichRuntime';

describe('enrichDisabled', () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
  });
  it('is on by default', () => expect(enrichDisabled('')).toBe(false));
  it('is off with ?enrich=off and stays off for the session', () => {
    expect(enrichDisabled('?enrich=off')).toBe(true);
    expect(enrichDisabled('')).toBe(true);
  });
  it('ignores other values', () => expect(enrichDisabled('?enrich=on')).toBe(false));
});
