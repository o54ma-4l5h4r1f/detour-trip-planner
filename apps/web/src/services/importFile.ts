import type { Place } from '@detour/shared';
import { ImportError, parseSavedPlaces, type ImportStats } from '../lib/importer';
import { applyCities, unifyCityVariants } from '../lib/cities';
import { resolveCountries } from '../lib/geo';
import { cityResolver } from './cityResolver';
import { loadPreparedWorld } from './borders';
import { importTrip, looksLikeTrip, MAX_FILE_BYTES, TripFileError, type ParsedTrip } from '../lib/tripFile';

export interface ImportOutcome {
  places: Place[];
  unresolved: Place[];
  stats: ImportStats;
  countries: number;
}

export type ImportRead = ({ kind: 'takeout' } & ImportOutcome) | { kind: 'trip'; trip: ParsedTrip };

/** Parse in the browser only (nothing is uploaded), then fill countries and cities locally. */
export async function importFile(file: File): Promise<ImportOutcome> {
  const r = await readImportFile(file);
  if (r.kind === 'trip') throw new ImportError('That is a Detour trip file, not a Google Takeout export.');
  return r;
}

/** Google Takeout "Saved Places.json" or a Detour trip file (told apart by shape). Throws ImportError / TripFileError. */
export async function readImportFile(file: File): Promise<ImportRead> {
  if (file.size > MAX_FILE_BYTES) throw new ImportError('That file is too large to import.');
  let json: unknown;
  try {
    json = JSON.parse(await file.text());
  } catch {
    throw new ImportError('That file is not valid JSON. Please choose "Saved Places.json" from Google Takeout, or a Detour trip file.');
  }
  if (looksLikeTrip(json)) {
    try {
      return { kind: 'trip', trip: importTrip(json) };
    } catch (e) {
      throw e instanceof TripFileError ? new ImportError(e.message) : e;
    }
  }
  return { kind: 'takeout', ...(await fromTakeout(json)) };
}

async function fromTakeout(json: unknown): Promise<ImportOutcome> {
  const res = parseSavedPlaces(json);
  let places = res.places.filter((p) => p.coords);
  if (places.some((p) => p.coords && !p.countryCode)) {
    try {
      places = resolveCountries(places, await loadPreparedWorld());
    } catch {
      /* borders unavailable: leave countries unresolved */
    }
  }
  places = unifyCityVariants(applyCities(places, await cityResolver.resolve(places)));
  return {
    places,
    unresolved: res.unresolved,
    stats: res.stats,
    countries: new Set(places.map((p) => p.countryCode ?? '??')).size,
  };
}
