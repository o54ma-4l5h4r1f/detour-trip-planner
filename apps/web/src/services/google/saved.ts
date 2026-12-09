/**
 * Google ratings for SAVED places. Independent of the keyless enricher (which keeps running and is the fallback for
 * everything): once signed in and confirmed, places inside the trip's scope that have a position get ONE Google text
 * search each (batches of 20) and a confident match (matchConfidence >= 0.6) lays rating, price and opening hours over
 * the place. Any Google error just stops this runner; the keyless data is already there.
 * Gates, all of them: the lookup switch / notice / ?enrich=off (lookupsAllowed), being signed in, and the first-use
 * confirmation (googleSession.ask). Results are session content: see lib/enrichMerge.stripGoogle.
 */
import { inScope } from '../enrich';
import { useStore } from '../../state/store';
import { lookupsAllowed } from '../lookupGate';
import { googleSession } from './session';
import { CONFIDENT } from '../../lib/enrichMerge';
import type { Place } from '@detour/shared';

const BATCH = 20;
const done = new Set<string>();
let running = false;
let again = false;
let epochSeen = -1;

const todo = (): Place[] => {
  const s = useStore.getState();
  return s.places.filter((p) => p.coords && p.category !== 'stay' && inScope(s, p) && p.source !== 'discover' && !done.has(p.id));
};

export async function runGoogleSaved(): Promise<void> {
  const gs = googleSession();
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      const snap = gs.getSnapshot();
      if (!snap.signedIn || snap.problem || snap.savedDeclined || !lookupsAllowed()) break;
      const list = todo();
      if (list.length === 0) break;
      if (!(await gs.ask('saved', list.length))) break;
      const g = gs.google();
      if (!g) break;
      for (let i = 0; i < list.length; i += BATCH) {
        const chunk = list.slice(i, i + BATCH);
        let out;
        try {
          out = await g.detailsBatch(chunk.map((p) => ({ name: p.name, ...(p.coords ? { lat: p.coords.lat, lng: p.coords.lng } : {}) })));
        } catch {
          return; // the session already holds the plain-language problem; the keyless data stays
        }
        if (!gs.signedIn || !lookupsAllowed()) return;
        const rows: Array<{ id: string; d: NonNullable<(typeof out)[number]> }> = [];
        chunk.forEach((p, k) => {
          done.add(p.id);
          const d = out[k];
          if (d && (d.matchConfidence ?? 0) >= CONFIDENT) {
            rows.push({ id: p.id, d });
            gs.remember(p.id, d);
          }
        });
        if (rows.length > 0) useStore.getState().applyEnrichment({ google: rows });
      }
    } while (again);
  } finally {
    running = false;
  }
}

/** Sign-out: forget what Google gave (places go back to what the keyless sources said). */
export function clearGoogleSaved(): void {
  done.clear();
  useStore.getState().applyEnrichment({ googleClear: true });
}

let wired = false;
/** Call once at startup, only when the feature is configured. */
export function startGoogleSaved(): void {
  if (wired) return;
  wired = true;
  const gs = googleSession();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poke = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void runGoogleSaved(), 300);
  };
  gs.subscribe(() => {
    const s = gs.getSnapshot();
    if (s.epoch === epochSeen) return;
    epochSeen = s.epoch;
    if (!s.signedIn) clearGoogleSaved();
    else poke();
  });
  useStore.subscribe((s, prev) => {
    if (s.places !== prev.places || s.countries !== prev.countries || s.cities !== prev.cities || s.lookups !== prev.lookups) poke();
  });
}
