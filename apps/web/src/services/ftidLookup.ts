import type { LatLng } from '@detour/shared';
import { LOCATE_MIN } from '../lib/enrichMerge';
import { getKeyless } from './places';

/**
 * Resolves a place exported without coordinates. A bare ftid cannot be resolved without Google, so the lookup
 * goes by the saved NAME through the app's places provider (Nominatim). The Enricher uses the same provider call
 * in the background and records the result in the store; this is the one-shot version for other callers.
 */
export interface FtidLookup {
  lookup(ftid: string, name?: string): Promise<LatLng | null>;
}

export const ftidLookup: FtidLookup = {
  async lookup(ftid, name) {
    if (!name?.trim()) return null; // nothing to search for
    try {
      const d = await getKeyless().details({ name, ftid });
      return d?.resolved && d.coords && (d.matchConfidence ?? 0) >= LOCATE_MIN ? d.coords : null;
    } catch {
      return null;
    }
  },
};
