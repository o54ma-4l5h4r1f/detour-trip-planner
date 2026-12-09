import type { Place } from '@detour/shared';
import { ImportError, parseSavedPlaces, type ImportStats } from '../lib/importer';
import { applyCities, unifyCityVariants } from '../lib/cities';
import { resolveCountries } from '../lib/geo';
import { cityResolver } from './cityResolver';
import { loadPreparedWorld } from './borders';
import { importTakeoutFiles } from '../lib/takeoutImport';
import { classifyPath, readTakeoutZip, ZipUnsupported, type TakeoutFile } from '../lib/zipRead';
import { importTrip, looksLikeTrip, MAX_FILE_BYTES, TripFileError, type ParsedTrip } from '../lib/tripFile';

export interface ImportOutcome {
  /** Rows / features read per list. */
  perList?: Record<string, number>;
  /** Files that could not be read (the rest was imported). */
  problems?: string[];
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

/** A picked or dropped file with the path it had inside a folder ('' / bare name for loose files). */
export interface PickedFile {
  file: File;
  path: string;
}

const isZip = (f: File): boolean => /\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed';

/**
 * Several files, a folder, or the Takeout .zip. Only Saved Places.json, Saved/*.csv and Labeled places.json are read;
 * every other file is ignored unread. A single file that is a Detour trip file restores the trip instead.
 */
export async function readImportFiles(picked: readonly PickedFile[]): Promise<ImportRead> {
  if (picked.length === 1 && !isZip(picked[0]!.file) && /\.json$/i.test(picked[0]!.file.name) && !classifyPath(picked[0]!.path)) return readImportFile(picked[0]!.file);
  const files: TakeoutFile[] = [];
  for (const { file, path } of picked) {
    if (file.size > 200 * 1024 * 1024) throw new ImportError(`${file.name} is too large to import.`);
    if (isZip(file)) {
      try {
        files.push(...(await readTakeoutZip(new Uint8Array(await file.arrayBuffer()))));
      } catch (e) {
        if (e instanceof ZipUnsupported) throw new ImportError(e.message);
        throw new ImportError('That zip file could not be read. Please unzip it and drop the files or the Saved folder.');
      }
      continue;
    }
    const slash = path.includes('/');
    const c = classifyPath(path || file.name);
    if (c) files.push({ kind: c.kind, ...(c.list ? { list: c.list } : {}), text: await file.text() });
    else if (!slash && /\.csv$/i.test(file.name)) files.push({ kind: 'list', list: file.name.replace(/\.csv$/i, ''), text: await file.text() }); // a loose CSV is a list
    else if (!slash && /\.json$/i.test(file.name)) files.push({ kind: 'starred', text: await file.text() });
  }
  if (files.length === 0) throw new ImportError('No Google Takeout files found. Drop the whole Takeout .zip, the Saved folder, or Saved Places.json.');
  const r = importTakeoutFiles(files);
  return { kind: 'takeout', ...(await finish(r.places, r.unresolved, r.stats, r.perList, r.problems)) };
}

async function fromTakeout(json: unknown): Promise<ImportOutcome> {
  const res = parseSavedPlaces(json);
  return finish(res.places, res.unresolved, res.stats);
}

async function finish(all: Place[], unresolved: Place[], stats: ImportStats, perList?: Record<string, number>, problems?: string[]): Promise<ImportOutcome> {
  let places = all.filter((p) => p.coords);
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
    unresolved: unresolved.filter((p) => !p.coords),
    stats,
    ...(perList ? { perList } : {}),
    ...(problems && problems.length > 0 ? { problems } : {}),
    countries: new Set(places.map((p) => p.countryCode ?? '??')).size,
  };
}
