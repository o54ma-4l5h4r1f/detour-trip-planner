import { describe, expect, it } from 'vitest';
import { itineraryText } from './text';
import type { Itinerary, ItRow } from './model';

const rows: ItRow[] = [
  { kind: 'start', name: 'Hotel Test', timeText: '09:00', coords: { lat: 1, lng: 1 } },
  { kind: 'stop', placeId: 'a', name: 'Test Cafe', typeLabel: 'Café', address: '', coords: { lat: 1, lng: 1 }, mapsUrl: '', arrive: 552, depart: 600, arriveText: '09:12', dwellMin: 45, dwellText: '45 min', warnings: ['Opens at 10:00'], legText: 'Walk 12 min · 850 m', legMode: 'walk', navigateUrl: null, fromName: 'Hotel Test' },
  { kind: 'meal', label: 'Lunch break', timeText: '12:30', durationMin: 60 },
  { kind: 'leg', text: 'Drive 25 min · 14 km', mode: 'drive', toName: 'Hotel Test', navigateUrl: null, back: true },
  { kind: 'end', name: 'Hotel Test', timeText: '19:00', coords: { lat: 1, lng: 1 } },
];
const trip: Itinerary = {
  title: 'Testville trip', dateRange: '12 March 2030 – 13 March 2030', startDate: '2030-03-12', city: 'Testville', leftover: [{ name: 'Later Museum', typeLabel: 'Culture' }],
  days: [
    { index: 0, date: '2030-03-12', dateLabel: 'Tue 12 Mar', weather: '18° Clear (forecast)', leaveText: '09:00', backText: '19:00', startStay: 'Hotel Test', endStay: 'Hotel Test', moved: false, rows, stops: [rows[1] as never], links: [{ url: 'https://www.google.com/maps/dir/?api=1&origin=1%2C1&destination=1%2C1', part: 1, parts: 1, mode: 'driving', waypoints: 0 }], summary: '1 stop' },
    { index: 1, date: '2030-03-13', dateLabel: 'Wed 13 Mar', weather: '', leaveText: '09:00', backText: '19:00', startStay: 'Hotel Test', endStay: 'Hotel Test', moved: false, rows: [], stops: [], links: [], summary: '0 stops' },
  ],
};

describe('itinerary as text', () => {
  const t = itineraryText(trip);
  it('reads like a chat message', () => {
    expect(t).toContain('Testville trip\n12 March 2030 – 13 March 2030');
    expect(t).toContain('Day 1 · Tue 12 Mar · 18° Clear (forecast)');
    expect(t).toContain('  09:12  Test Cafe (Café, 45 min)');
    expect(t).toContain('Walk 12 min · 850 m');
    expect(t).toContain('! Opens at 10:00');
    expect(t).toContain('12:30  Lunch break (60 min)');
    expect(t).toContain('Drive 25 min · 14 km to Hotel Test');
    expect(t).toContain('19:00  Back at Hotel Test');
    expect(t).toContain('Day 2 · Wed 13 Mar\n  A free day.');
    expect(t).toContain('Map: https://www.google.com/maps/dir/');
    expect(t).toContain("Didn't fit: Later Museum");
  });
  it('has no HTML and no rating', () => {
    expect(t).not.toMatch(/<|★/);
  });
});
