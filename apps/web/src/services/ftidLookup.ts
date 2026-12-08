import type { LatLng } from '@detour/shared';

/** Resolves a place exported without coordinates. Backend not ready yet: always unresolved. */
export interface FtidLookup {
  lookup(ftid: string): Promise<LatLng | null>;
}
export const ftidLookup: FtidLookup = { lookup: () => Promise.resolve(null) };
