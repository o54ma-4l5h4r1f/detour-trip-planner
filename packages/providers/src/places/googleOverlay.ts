/**
 * Optional Google layer over the keyless CompositePlacesProvider.
 *
 * - Google absent (or disabled by an auth/permission failure): behaves exactly like the composite.
 * - nearby: keyless and Google run in parallel; Google records win for rating / price / hours / photos, keyless
 *   records keep their Wikipedia/Wikidata links and popularity. Rating-type filters are applied AFTER the merge
 *   (keyless records have no rating and would otherwise be dropped before they can be enriched).
 * - details/detailsBatch: Google first for saved places, OSM path for whatever Google could not answer or when
 *   Google fails (`place.source` says who answered; `lastGoogleError` says why Google was skipped).
 *
 * Google content is session-only (see google.ts); never persist merged records that carry `source: 'google'`.
 */
import { haversineM } from '@detour/shared';
import { ProviderError } from '../core';
import { nameSimilarity } from '../osm/match';
import { OSM_CAPABILITIES } from '../osm/OsmPlacesProvider';
import type { PhotoResult } from '../osm/photos';
import type { CompositePlacesProvider, DetailsBatchOptions, StreamHandlers, StreamResult } from './composite';
import { isGooglePhotoName, type GooglePlacesProvider } from './google';
import {
  matchesFilters,
  type NearbyQuery,
  type PlaceDetails,
  type PlaceRef,
  type PlacesCapabilities,
  type PlacesProvider,
  type ResolvedPhoto,
} from './types';

export const GOOGLE_CAPABILITIES: PlacesCapabilities = { ratings: true, price: true, popularTimes: false, photos: true };

/** Same venue when the names are alike and the points are this close. */
const DEDUPE_NAME = 0.75;
const DEDUPE_M = 150;

export type GoogleState = 'off' | 'ok' | 'failed' | 'disabled';
export interface OverlayStreamResult extends StreamResult {
  google: GoogleState;
  googleError?: string;
}

/** Fields from the Google record laid over the keyless one. */
export function mergeGoogleInto(keyless: PlaceDetails, g: PlaceDetails): PlaceDetails {
  const out: PlaceDetails = { ...keyless, ...g, category: keyless.category !== 'other' && g.category === 'other' ? keyless.category : g.category };
  out.hours = g.hours ?? keyless.hours;
  out.visitMinutes = keyless.visitMinutes ?? g.visitMinutes;
  if (g.photos.length === 0) {
    out.photos = keyless.photos;
    if (keyless.photoCredits) out.photoCredits = keyless.photoCredits;
    delete out.photoAttributions;
  }
  for (const k of ['wikipedia', 'wikidata', 'commons', 'popularity', 'phone', 'countryCode'] as const) {
    if (keyless[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = keyless[k];
  }
  out.website = g.website ?? keyless.website ?? (undefined as unknown as string);
  if (out.website === undefined) delete out.website;
  out.source = 'google';
  return out;
}

export function mergeNearby(keyless: readonly PlaceDetails[], google: readonly PlaceDetails[]): PlaceDetails[] {
  const used = new Set<number>();
  const merged: PlaceDetails[] = [];
  for (const g of google) {
    let hit = -1;
    let hitD = Infinity;
    keyless.forEach((k, i) => {
      if (used.has(i) || !k.coords || !g.coords) return;
      const d = haversineM(k.coords, g.coords);
      if (d <= DEDUPE_M && d < hitD && nameSimilarity(k.name, g.name) >= DEDUPE_NAME) {
        hit = i;
        hitD = d;
      }
    });
    const k = hit >= 0 ? keyless[hit] : undefined;
    if (k) used.add(hit);
    merged.push(k ? mergeGoogleInto(k, g) : g);
  }
  return [...merged, ...keyless.filter((_, i) => !used.has(i))];
}

/** Rating-based filters need Google data; everything else the keyless sources can already apply. */
const withoutGoogleFilters = (q: NearbyQuery): NearbyQuery => {
  const { minRating: _a, minRatings: _b, maxPrice: _c, openAfter21: _d, ...rest } = q;
  return rest;
};

export class GoogleRatingsOverlay implements PlacesProvider {
  readonly mock = false;
  /** Why Google was last skipped (null when it never failed). */
  lastGoogleError: ProviderError | null = null;
  private disabled = false;

  constructor(
    private base: CompositePlacesProvider,
    private google: GooglePlacesProvider | null = null,
  ) {}

  /** Swap Google in/out (sign-in / sign-out). Clears a previous auth failure. */
  setGoogle(g: GooglePlacesProvider | null): void {
    this.google = g;
    this.disabled = false;
    this.lastGoogleError = null;
  }
  get googleActive(): boolean {
    return this.google !== null && !this.disabled;
  }
  get capabilities(): PlacesCapabilities {
    return this.googleActive ? GOOGLE_CAPABILITIES : OSM_CAPABILITIES;
  }

  /** Retry means retry: forwarded to the keyless composite. */
  forgetOverpassFailure(): void {
    this.base.forgetOverpassFailure();
  }

  private active(): GooglePlacesProvider | null {
    return this.googleActive ? this.google : null;
  }
  private noteFailure(e: unknown): void {
    this.lastGoogleError = e instanceof ProviderError ? e : new ProviderError(502, 'upstream_error', 'Google lookup failed');
    // sign-in / permission problems will not fix themselves: stop paying for doomed calls until setGoogle()
    if (this.lastGoogleError.code === 'google_auth' || this.lastGoogleError.code === 'google_forbidden') this.disabled = true;
  }

  async nearbyStream(q: NearbyQuery, h: StreamHandlers = {}): Promise<OverlayStreamResult> {
    const g = this.active();
    if (!g) return { ...(await this.base.nearbyStream(q, h)), google: 'off' };
    const gp = g.nearby(q).then(
      (items) => ({ items }),
      (e: unknown) => ({ error: e }),
    );
    const view = await this.base.nearbyStream(withoutGoogleFilters(q), h);
    const gr = await gp;
    if ('error' in gr) {
      this.noteFailure(gr.error);
      const items = view.items.filter((p) => matchesFilters(p, q));
      return { ...view, items, google: this.disabled ? 'disabled' : 'failed', googleError: this.lastGoogleError?.code ?? 'upstream_error' };
    }
    const items = mergeNearby(view.items, gr.items).filter((p) => matchesFilters(p, q));
    return { ...view, items: items.slice(0, Math.max(1, q.limit ?? 300)), google: 'ok' };
  }

  async nearby(q: NearbyQuery): Promise<PlaceDetails[]> {
    const g = this.active();
    if (!g) return this.base.nearby(q);
    const [k, gr] = await Promise.allSettled([this.base.nearby(withoutGoogleFilters(q)), g.nearby(q)]);
    if (gr.status === 'rejected') {
      this.noteFailure(gr.reason);
      if (k.status === 'rejected') throw k.reason;
      return k.value.filter((p) => matchesFilters(p, q));
    }
    const keyless = k.status === 'fulfilled' ? k.value : [];
    return mergeNearby(keyless, gr.value)
      .filter((p) => matchesFilters(p, q))
      .slice(0, Math.max(1, q.limit ?? 300));
  }

  async details(ref: PlaceRef): Promise<PlaceDetails | null> {
    const [p] = await this.detailsBatch([ref], { photos: true });
    return p ?? null;
  }

  async detailsBatch(refs: readonly PlaceRef[], opts?: DetailsBatchOptions): Promise<(PlaceDetails | null)[]> {
    const g = this.active();
    if (!g) return this.base.detailsBatch(refs, opts);
    let out: (PlaceDetails | null)[];
    try {
      out = await g.detailsBatch(refs, opts);
    } catch (e) {
      this.noteFailure(e);
      return this.base.detailsBatch(refs, opts);
    }
    const missing = out.flatMap((p, i) => (p === null ? [i] : []));
    if (missing.length > 0) {
      const { onProgress: _p, onPlace, ...rest } = opts ?? {};
      const fb = await this.base.detailsBatch(missing.map((i) => refs[i] as PlaceRef), {
        ...rest,
        ...(onPlace ? { onPlace: (u) => onPlace({ ...u, index: missing[u.index] ?? u.index }) } : {}),
      });
      missing.forEach((i, j) => {
        out[i] = fb[j] ?? null;
      });
    }
    return out;
  }

  // ---- photos: Google names resolve through the provider, everything else stays a direct URL ----
  async resolvePhoto(photoName: string, maxWidthPx: number): Promise<ResolvedPhoto | null> {
    if (isGooglePhotoName(photoName)) {
      const g = this.active();
      if (!g) return null;
      try {
        return await g.resolvePhoto(photoName, maxWidthPx);
      } catch (e) {
        this.noteFailure(e);
        return null;
      }
    }
    return { url: this.base.photoUrl(photoName, maxWidthPx), credits: [] };
  }
  photosFor(p: Pick<PlaceDetails, 'wikidata' | 'wikipedia' | 'commons'>, width?: number): Promise<PhotoResult> {
    return this.base.photosFor(p, width);
  }
  photoUrl(ref: string, maxWidth: number): string {
    return isGooglePhotoName(ref) ? '' : this.base.photoUrl(ref, maxWidth);
  }
  async photo(ref: string, maxWidth: number): Promise<Response> {
    const g = this.active();
    if (isGooglePhotoName(ref) && g) return g.photo(ref, maxWidth);
    return this.base.photo(ref, maxWidth);
  }
}
