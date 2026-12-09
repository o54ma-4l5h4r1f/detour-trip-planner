import { useMemo } from 'react';
import { useStore } from '../../state/store';
import { useTripWeather } from '../../screens/plan/useTripWeather';
import { buildItinerary, type Itinerary, type ItDay, type ItineraryInput } from './model';
import type { State } from '../../state/store';

/** The itinerary of the current plan (null without one). Pure: used by the print layout, the calendar and the text copy. */
export function itineraryOf(s: Pick<State, 'plan' | 'places' | 'stays' | 'settings'>, weather?: ItineraryInput['weather']): Itinerary | null {
  if (!s.plan || s.plan.days.length === 0) return null;
  return buildItinerary({ plan: s.plan, places: s.places, stays: s.stays, settings: s.settings, ...(weather ? { weather } : {}) });
}

/** Itinerary for rendering links (no weather: it is not needed there and would re-fetch). */
export function useItinerary(): Itinerary | null {
  const plan = useStore((s) => s.plan);
  const places = useStore((s) => s.places);
  const stays = useStore((s) => s.stays);
  const settings = useStore((s) => s.settings);
  return useMemo(() => itineraryOf({ plan, places, stays, settings }), [plan, places, stays, settings]);
}

export function useItineraryDay(d: number): ItDay | null {
  return useItinerary()?.days[d] ?? null;
}

export { useTripWeather };
