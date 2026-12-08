import type { Place } from '@detour/shared';
import { ImportError, parseSavedPlaces, type ImportStats } from '../lib/importer';
import { applyCities } from '../lib/cities';
import { resolveCountries } from '../lib/geo';
import { cityResolver } from './cityResolver';
import { loadPreparedWorld } from './borders';

export interface ImportOutcome {
  places: Place[];
  unresolved: Place[];
  stats: ImportStats;
  countries: number;
}

/** Parse in the browser only (nothing is uploaded), then fill countries and cities locally. */
export async function importFile(file: File): Promise<ImportOutcome> {
  let json: unknown;
  try {
    json = JSON.parse(await file.text());
  } catch {
    throw new ImportError('That file is not valid JSON. Please choose "Saved Places.json" from Google Takeout.');
  }
  const res = parseSavedPlaces(json);
  let places = res.places.filter((p) => p.coords);
  if (places.some((p) => p.coords && !p.countryCode)) {
    try {
      places = resolveCountries(places, await loadPreparedWorld());
    } catch {
      /* borders unavailable: leave countries unresolved */
    }
  }
  places = applyCities(places, await cityResolver.resolve(places));
  return {
    places,
    unresolved: res.unresolved,
    stats: res.stats,
    countries: new Set(places.map((p) => p.countryCode ?? '??')).size,
  };
}
