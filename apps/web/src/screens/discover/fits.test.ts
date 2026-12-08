import { describe, expect, it } from 'vitest';
import { fitsYourTrip } from './fits';
import { estimateLeg, legInfo, legText, type LegSource } from './legs';
import { at, saved } from './testkit';

const stays = [{ id: 'stay-1', name: 'Test Inn', coords: at(0), fromNight: 0 }];
const a = saved({ id: 'a', name: 'Alpha', coords: at(1) });
const b = saved({ id: 'b', name: 'Beta', coords: at(4) });
const base = { id: 'osm:node/1', at: at(1.2), stays, scope: [a, b], places: [a, b], assignments: [{ placeIds: ['b'], locked: false }, { placeIds: ['a'], locked: false }], walkLimitMin: 20, leg: estimateLeg };

describe('legs', () => {
  it('walks within the limit, drives beyond it', () => {
    expect(legInfo(estimateLeg, at(0), at(0.5), 20).mode).toBe('walk');
    expect(legInfo(estimateLeg, at(0), at(3), 20).mode).toBe('drive');
    expect(legInfo(estimateLeg, at(0), at(0.5), 3).mode).toBe('drive');
  });
  it('formats like the prototype', () => {
    const l = legInfo(estimateLeg, at(0), at(0.5), 20);
    expect(legText(l)).toMatch(/^Walk \d+ min · \d+ m$/);
    expect(legText(legInfo(estimateLeg, at(0), at(6), 20))).toMatch(/^Drive \d+ min · \d\.\d km$/);
  });
  it('uses real values when the source has them', () => {
    const real: LegSource = () => ({ walkSec: 600, driveSec: 100, walkM: 777, driveM: 999, real: true });
    expect(legInfo(real, at(0), at(5), 20)).toEqual({ mode: 'walk', min: 10, m: 777, real: true });
    expect(legInfo(real, at(0), at(5), 5)).toEqual({ mode: 'drive', min: 100 / 60, m: 999, real: true });
  });
});

describe('fits your trip', () => {
  it('from the stay, nearest saved place, closest day', () => {
    const r = fitsYourTrip(base);
    expect(r.fromStay?.mode).toBe('walk');
    expect(r.nearest?.place.id).toBe('a');
    expect(r.closestDay?.day).toBe(1);
    expect(r.closestDay?.m).toBeLessThan(300);
  });
  it('ignores the place itself and handles no plan / no stay', () => {
    const r = fitsYourTrip({ ...base, id: 'a', at: at(1), assignments: [] });
    expect(r.nearest?.place.id).toBe('b');
    expect(r.closestDay).toBeNull();
    expect(fitsYourTrip({ ...base, stays: [] }).fromStay).toBeNull();
    expect(fitsYourTrip({ ...base, scope: [], places: [] }).nearest).toBeNull();
  });
});
