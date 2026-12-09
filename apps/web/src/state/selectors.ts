import type { Category, Place } from '@detour/shared';
import { CATEGORIES } from '@detour/shared';
import { matchesQuery } from '../lib/search';
import { listOk } from '../lib/lists';

/** The slice of store state the selectors need (keeps them testable without the store). */
export interface SelectionState {
  places: Place[];
  countries: Record<string, boolean>;
  cities: Record<string, boolean>;
  cats: Partial<Record<Category, boolean>>;
  /** Selected Google Maps lists (name or group -> true); empty / absent = every list. */
  lists?: Record<string, boolean> | undefined;
}

export const cityKey = (cc: string | undefined, city: string | undefined): string => `${cc ?? '??'}|${city ?? ''}`;
export const placeCity = (p: Place): string => p.city ?? 'Elsewhere';

export const anyCountry = (s: Pick<SelectionState, 'countries'>): boolean => Object.values(s.countries).some(Boolean);
export const anyCategory = (s: Pick<SelectionState, 'cats'>): boolean => Object.values(s.cats).some(Boolean);
/**
 * A place the user added from Discover is part of the trip until removed, whatever the Explore filters say
 * (its type, country and city need not be selected).
 */
export const isAdded = (p: Pick<Place, 'source'>): boolean => p.source === 'discover';

/** The type filter and the list filter both pass (places added from Discover always do). */
export const categoryOk = (s: Pick<SelectionState, 'cats' | 'lists'>, p: Place): boolean =>
  isAdded(p) || ((!anyCategory(s) || !!s.cats[p.category]) && listOk(s.lists ?? {}, p));

export function inSelection(s: SelectionState, p: Place): boolean {
  return (
    isAdded(p) ||
    (!!s.countries[p.countryCode ?? '??'] &&
      !!s.cities[cityKey(p.countryCode, placeCity(p))] &&
      categoryOk(s, p))
  );
}

/** Places that are mapped (have coordinates) and match the current selection (everything when no country is picked). */
export function selectScope(s: SelectionState): Place[] {
  return anyCountry(s) ? s.places.filter((p) => inSelection(s, p)) : s.places.filter((p) => categoryOk(s, p));
}

export type PinState = 'active' | 'must' | 'hollow' | 'off';

export function pinState(s: SelectionState, p: Place, any = anyCountry(s)): PinState {
  const ok = categoryOk(s, p);
  const countryOn = !!s.countries[p.countryCode ?? '??'] && ok;
  const inS = countryOn && !!s.cities[cityKey(p.countryCode, placeCity(p))];
  const active = isAdded(p) || inS || (!any && ok);
  if (active) return p.mustSee ? 'must' : 'active';
  return countryOn ? 'hollow' : 'off';
}

export function countByCountry(places: Place[]): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const p of places) m.set(p.countryCode ?? '??', (m.get(p.countryCode ?? '??') ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

export function countByCity(places: Place[], cc: string): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const p of places) if ((p.countryCode ?? '??') === cc) m.set(placeCity(p), (m.get(placeCity(p)) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** Category counts among the selected countries/cities, or among all places when no country is picked. */
export function countByCategory(s: SelectionState): Array<[Category, number]> {
  const base = (anyCountry(s)
    ? s.places.filter((p) => s.countries[p.countryCode ?? '??'] && s.cities[cityKey(p.countryCode, placeCity(p))])
    : s.places
  ).filter((p) => isAdded(p) || listOk(s.lists ?? {}, p));
  const m = new Map<Category, number>();
  for (const p of base) m.set(p.category, (m.get(p.category) ?? 0) + 1);
  return CATEGORIES.filter((c) => m.has(c))
    .map((c): [Category, number] => [c, m.get(c) ?? 0])
    .sort((a, b) => b[1] - a[1]);
}

export const searchText = (p: Place, countryName: string): string =>
  `${p.name} ${p.address ?? ''} ${p.city ?? ''} ${p.region ?? ''} ${countryName}`;

export function filterPlaces(s: SelectionState, query: string, countryName: (cc: string) => string): Place[] {
  return selectScope(s).filter((p) => matchesQuery(searchText(p, countryName(p.countryCode ?? '')), query));
}
