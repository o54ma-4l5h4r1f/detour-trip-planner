import { describe, expect, it } from 'vitest';
import { lookupsAllowedFor, lookupsWaiting, resolveAllowedFor } from './lookupGate';

const f = (o: Partial<{ on: boolean; forcedOff: boolean; ack: boolean }>) => ({ on: true, forcedOff: false, ack: false, ...o });

describe('lookup gate', () => {
  it('unanswered notice: closed and waiting', () => {
    expect(lookupsAllowedFor(f({}))).toBe(false);
    expect(lookupsWaiting(f({}))).toBe(true);
  });
  it('accepted: open', () => {
    expect(lookupsAllowedFor(f({ ack: true }))).toBe(true);
    expect(lookupsWaiting(f({ ack: true }))).toBe(false);
  });
  it('turned off: closed, not waiting', () => {
    expect(lookupsAllowedFor(f({ ack: true, on: false }))).toBe(false);
    expect(lookupsWaiting(f({ on: false, ack: true }))).toBe(false);
  });
  it('?enrich=off: closed even when answered', () => {
    expect(lookupsAllowedFor(f({ ack: true, forcedOff: true }))).toBe(false);
    expect(lookupsWaiting(f({ forcedOff: true }))).toBe(false);
  });

  it('explicit by-name resolution needs no answer to the notice, but never overrides the switch or ?enrich=off', () => {
    expect(resolveAllowedFor(f({}))).toBe(true); // unanswered: the click itself authorises name searches only
    expect(lookupsAllowedFor(f({}))).toBe(false); // ...and opens nothing else
    expect(resolveAllowedFor(f({ on: false }))).toBe(false);
    expect(resolveAllowedFor(f({ forcedOff: true, ack: true }))).toBe(false);
  });
});
