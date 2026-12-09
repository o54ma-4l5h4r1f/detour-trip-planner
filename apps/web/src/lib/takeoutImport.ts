/**
 * Everything a Google Takeout can hold that Detour reads, turned into places:
 *  - `Saved Places.json` (starred places, GeoJSON)           -> list "Starred"
 *  - `Saved/<list>.csv` (one per list, no coordinates)       -> list = file name; located from the URL when it carries
 *                                                               coordinates, else name-only ("unresolved")
 *  - `Labeled places.json` / `Labelled places.json` (GeoJSON) -> list "Labelled: <label>"
 * Dedupe across all of them (lib/lists.ts mergePlaces).
 */
import { mapsUrlFor, type Place } from '@detour/shared';
import { guessCategory } from './categoryGuess';
import { ImportError, parseSavedPlaces, type ImportStats } from './importer';
import { cleanListName, cleanNote, LABELLED, mergePlaces, nameId } from './lists';
import { parseCsvUrl, parseListCsv } from './takeoutCsv';
import type { TakeoutFile } from './zipRead';

export interface TakeoutResult {
  places: Place[];
  unresolved: Place[];
  stats: ImportStats;
  /** Rows / features read per list name. */
  perList: Record<string, number>;
  /** Files that could not be read, for the message. */
  problems: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

export function placesFromCsv(text: string, listFile: string): { places: Place[]; skipped: number } {
  const list = cleanListName(listFile) || 'List';
  const places: Place[] = [];
  let skipped = 0;
  for (const row of parseListCsv(text)) {
    const info = parseCsvUrl(row.url);
    const name = (row.title || info.name || '').trim().slice(0, 200);
    if (!name) {
      skipped++;
      continue;
    }
    const coords = info.coords ?? null;
    const id = info.cid ? `cid:${info.cid}` : info.ftid ? `ftid:${info.ftid}` : coords ? `ll:${coords.lat},${coords.lng}` : nameId(name);
    const p: Place = {
      id,
      name,
      coords,
      coordsSource: coords ? 'url' : 'none',
      mapsUrl: mapsUrlFor({ ...(info.cid ? { cid: info.cid } : {}), coords, name }),
      category: guessCategory(name),
      categorySource: 'guess',
      mustSee: false,
      source: 'import',
      lists: [list],
    };
    if (info.cid) p.cid = info.cid;
    if (info.ftid) p.ftid = info.ftid;
    const note = cleanNote(row.note);
    if (note) p.note = note;
    places.push(p);
  }
  return { places, skipped };
}

export function placesFromLabelled(json: unknown): Place[] {
  if (!isObj(json) || !Array.isArray(json.features)) return [];
  const out: Place[] = [];
  for (const f of json.features as unknown[]) {
    if (!isObj(f)) continue;
    const props = isObj(f.properties) ? f.properties : {};
    const loc = isObj(props.location) ? props.location : {};
    const g = isObj(f.geometry) ? f.geometry.coordinates : undefined;
    if (!Array.isArray(g) || typeof g[0] !== 'number' || typeof g[1] !== 'number') continue;
    const [lng, lat] = g as [number, number];
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) continue;
    const label = str(props.label) ?? str(props.Label) ?? str(props.name) ?? str(props.Title) ?? str(props.title);
    const name = str(loc.name) ?? str(props.name) ?? str(props.Title) ?? str(props.title) ?? label ?? str(props.address) ?? str(loc.address);
    if (!name) continue;
    const coords = { lat, lng };
    const p: Place = {
      id: `ll:${lat},${lng}`,
      name: name.slice(0, 200),
      coords,
      coordsSource: 'export',
      mapsUrl: mapsUrlFor({ coords, name }),
      category: guessCategory(name),
      categorySource: 'guess',
      mustSee: false,
      source: 'import',
      lists: [cleanListName(label && label !== name ? `${LABELLED}: ${label}` : `${LABELLED}: ${name}`)],
    };
    const address = str(props.address) ?? str(loc.address);
    if (address) p.address = address.slice(0, 300);
    const cc = str(loc.country_code)?.toUpperCase();
    if (cc && /^[A-Z]{2}$/.test(cc)) p.countryCode = cc;
    out.push(p);
  }
  return out;
}

/** Parse every recognised file and merge. Throws ImportError only when nothing at all could be read. */
export function importTakeoutFiles(files: readonly TakeoutFile[]): TakeoutResult {
  const sets: Place[][] = [];
  const perList: Record<string, number> = {};
  const problems: string[] = [];
  let total = 0;
  let skipped = 0;
  for (const f of files) {
    try {
      if (f.kind === 'starred') {
        const r = parseSavedPlaces(JSON.parse(f.text));
        sets.push(r.places, r.unresolved.filter((u) => !r.places.includes(u)));
        perList.Starred = (perList.Starred ?? 0) + r.places.length;
        total += r.stats.total;
        skipped += r.stats.skipped;
      } else if (f.kind === 'list') {
        const r = placesFromCsv(f.text, f.list ?? 'List');
        sets.push(r.places);
        perList[f.list ?? 'List'] = (perList[f.list ?? 'List'] ?? 0) + r.places.length;
        total += r.places.length + r.skipped;
        skipped += r.skipped;
      } else {
        const ps = placesFromLabelled(JSON.parse(f.text));
        sets.push(ps);
        perList[LABELLED] = (perList[LABELLED] ?? 0) + ps.length;
        total += ps.length;
      }
    } catch (e) {
      problems.push(e instanceof ImportError ? e.message : `${f.list ?? f.kind}: could not be read`);
    }
  }
  const merged = mergePlaces([], sets.flat());
  if (merged.places.length + merged.unresolved.length === 0) {
    throw new ImportError(problems[0] ?? 'None of these files contained saved places. Choose Saved Places.json, the Saved folder (CSV lists) or the Takeout .zip.');
  }
  return {
    places: merged.places,
    unresolved: merged.unresolved,
    perList,
    problems,
    stats: {
      total,
      withCoords: merged.places.length,
      recoveredFromUrl: merged.places.filter((p) => p.coordsSource === 'url').length,
      unresolved: merged.unresolved.length,
      duplicatesRemoved: merged.duplicates,
      missingCountry: merged.places.filter((p) => !p.countryCode).length,
      skipped,
    },
  };
}
