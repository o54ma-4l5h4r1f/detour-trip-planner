import { useEffect, useState } from 'react';
import type { PhotoItem, PlacesProvider } from '@detour/providers';
import type { PhotoKind, PhotoMeta, Place } from '@detour/shared';
import { useStore } from '../state/store';
import { getKeyless } from './places';
import { lookupsAllowed, onLookupsClosed } from './lookupGate';
import { batchSettled, detailsFinal } from './photoBatch';

export interface PlacePhoto {
  /** Directly loadable image URL. */
  url: string;
  /** Attribution page (e.g. Wikimedia Commons file page, Openverse landing page) when the provider has one. */
  credit?: string;
  /** Absent = a real photo of the place. `nearby` = taken near it; `aerial` = a map-tile view of the spot. */
  kind?: PhotoKind;
  source?: PhotoMeta['source'];
  /** Author and licence, to be shown with Commons / Openverse images; Esri's attribution for aerial views. */
  author?: string;
  license?: string;
  /** Aerial: where the place lies in the image (percent from left / top). */
  focus?: { x: number; y: number };
}

const KINDS = new Set(['photo', 'nearby', 'aerial']);

/** Carry a PhotoMeta's provenance onto a PlacePhoto (real photos with nothing to say stay as they were). */
export function withMeta(base: PlacePhoto, m: PhotoMeta | undefined): PlacePhoto {
  if (!m) return base;
  return {
    ...base,
    ...(m.kind !== 'photo' ? { kind: m.kind } : {}),
    source: m.source,
    ...(m.credit ? { author: m.credit } : {}),
    ...(m.license ? { license: m.license } : {}),
    ...(m.creditUrl && !base.credit ? { credit: m.creditUrl } : {}),
    ...(m.focus ? { focus: m.focus } : {}),
  };
}

/** "Author · CC BY 2.0 · Wikimedia Commons" for the (i) link and the sheet. */
export function creditLine(p: Pick<PlacePhoto, 'author' | 'license' | 'source'>): string {
  const src = { commons: 'Wikimedia Commons', wikidata: 'Wikimedia Commons', wikipedia: 'Wikipedia', openverse: 'Openverse', esri: 'Esri', google: 'Google' }[p.source ?? 'commons'];
  return [p.author, p.license, src].filter(Boolean).join(' · ');
}

let provider: PlacesProvider | null = null;

/** The photo provider: the app's places provider (services/places.ts) unless a test injected another. */
export function getPlacesProvider(): PlacesProvider {
  return provider ?? getKeyless();
}

/** Tests: inject a provider (null = back to the default). Also resets the shared photo cache. */
export function setPlacesProvider(p: PlacesProvider | null): void {
  provider = p;
  photoService.reset();
}

const STORAGE_KEY = 'detour:photos';
const MAX_STORED = 400;

type Entry = PlacePhoto | null;
/** A provisional answer (a source failed, so a better one may exist) is asked again after this long. */
const RETRY_MS = 60_000;

export interface PhotoServiceOptions {
  provider: () => PlacesProvider;
  /** sessionStorage-like; omit/null to keep the cache in memory only. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Provider lookups in flight at once. */
  concurrency?: number;
  /** The lookup gate: no provider request while this is false. Default: the app's gate (lookupsAllowed). */
  allowed?: () => boolean;
  /**
   * The enricher's batched lookup for this place is pending (resolves with the place as it is afterwards, undefined
   * when lookups were switched off meanwhile); null when no batch is pending. Per-card queries wait for it.
   */
  batch?: (place: Place) => Promise<Place | undefined> | null;
  /**
   * "No photo" is final for this place: nothing is still going to fill it in (its details are done / none, or the
   * enricher never covers it). While false, an empty answer is not cached (asked again later). Default: always final.
   */
  final?: (place: Place) => boolean;
  /** "Use aerial views when no photo is found" (Trip menu). Default: the store's switch. */
  aerial?: () => boolean;
  /** The place belongs to the current trip (aerial tiles load without lookup consent only for those). Default: the store. */
  inTrip?: (place: Place) => boolean;
}

interface Job {
  run: () => void;
  drop: () => void;
}

/**
 * Photo URL lookup per place: cached in memory and in sessionStorage (URLs only: never image bytes,
 * and never inline `data:` URLs), de-duplicated while in flight, and limited to a few lookups at once.
 */
export class PhotoService {
  private mem = new Map<string, Entry>();
  /** Provisional entries (by key) and when they may be asked again. */
  private retryAt = new Map<string, number>();
  /** Aerial views shown without lookup consent (never mixed into `mem`, which belongs to the consented lookups). */
  private aerialOnly = new Map<string, Entry>();
  private inflight = new Map<string, Promise<Entry>>();
  private queue: Job[] = [];
  private running = 0;
  private loaded = false;
  private epoch = 0;
  /** Provider lookups started (diagnostics / tests). */
  lookups = 0;
  /** Highest number of lookups that ran at the same time (tests). */
  peak = 0;

  constructor(private opts: PhotoServiceOptions) {}

  private get limit(): number {
    return Math.max(1, this.opts.concurrency ?? 4);
  }

  private get allowed(): boolean {
    return (this.opts.allowed ?? lookupsAllowed)();
  }

  /** Lookups were switched off: queued work is dropped, nothing new starts (what was fetched stays cached). */
  halt(): void {
    this.epoch++;
    const q = this.queue;
    this.queue = [];
    for (const j of q) j.drop(); // dropped, not run: they never count as lookups
  }

  reset(): void {
    this.epoch++;
    this.mem.clear();
    this.retryAt.clear();
    this.aerialOnly.clear();
    this.inflight.clear();
    this.halt();
    this.loaded = false;
    this.lookups = 0;
    this.peak = 0;
  }

  private get aerialOn(): boolean {
    return (this.opts.aerial ?? (() => useStore.getState().aerialViews))();
  }

  private key(place: Place, width: number): string {
    return `${place.id}|${width}${this.aerialOn ? '|a' : ''}`;
  }

  private tripPlace(place: Place): boolean {
    return (this.opts.inTrip ?? ((p) => useStore.getState().places.some((x) => x.id === p.id)))(place);
  }

  private fresh(key: string): Entry | undefined {
    const hit = this.mem.get(key);
    if (hit === undefined) return undefined;
    const at = this.retryAt.get(key);
    return at !== undefined && at < Date.now() ? undefined : hit;
  }

  private load(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = this.opts.storage?.getItem(STORAGE_KEY);
      if (!raw) return;
      const o = JSON.parse(raw) as Record<string, Entry>;
      for (const [k, v] of Object.entries(o)) if (v === null || (typeof v?.url === 'string' && /^https?:/.test(v.url) && (v.kind === undefined || KINDS.has(v.kind)))) this.mem.set(k, v);
    } catch {
      /* ignore a corrupt cache */
    }
  }

  private save(): void {
    if (!this.opts.storage) return;
    const o: Record<string, Entry> = {};
    const keys = [...this.mem.keys()].slice(-MAX_STORED);
    for (const k of keys) {
      const v = this.mem.get(k) as Entry;
      if (v === null || /^https?:/.test(v.url)) o[k] = v;
    }
    try {
      this.opts.storage.setItem(STORAGE_KEY, JSON.stringify(o));
    } catch {
      /* quota: the memory cache still works */
    }
  }

  /** Cached result: undefined = not looked up yet, null = looked up, no photo. */
  peekEntry(place: Place, width: number): Entry | undefined {
    this.load();
    const key = this.key(place, width);
    const own = this.ownPhoto(place, width);
    if (own) return own;
    const hit = this.fresh(key);
    if (hit !== undefined) return hit;
    return this.allowed ? undefined : this.aerialEntry(place, key);
  }

  private aerialEntry(place: Place, key: string): Entry | undefined {
    return this.aerialOn && place.coords && this.tripPlace(place) ? this.aerialOnly.get(key) : undefined;
  }

  /** Aerial view without lookup consent: a basemap-like tile of a place of the trip (no name or API call involved). */
  private async aerialOnlyRequest(place: Place, key: string): Promise<Entry> {
    const hit = this.aerialOnly.get(key);
    if (hit !== undefined) return hit;
    let r: Entry = null;
    try {
      const m = await this.opts.provider().aerialPhoto?.({ id: place.id, lat: place.coords!.lat, lng: place.coords!.lng });
      if (m) r = withMeta({ url: m.url }, m);
    } catch {
      r = null;
    }
    this.aerialOnly.set(key, r);
    return r;
  }

  /** Resolve the photo of a place (cached, de-duplicated, concurrency-limited). Never rejects. */
  request(place: Place, width: number): Promise<PlacePhoto | null> {
    this.load();
    const key = this.key(place, width);
    const own = this.ownPhoto(place, width);
    if (own) return Promise.resolve(own); // already on the place: no request, no queue
    if (!this.allowed) {
      // not cached: asked again once lookups are allowed. Only an aerial view of a trip place needs no consent.
      return this.aerialOn && place.coords && this.tripPlace(place) ? this.aerialOnlyRequest(place, key) : Promise.resolve(null);
    }
    const hit = this.fresh(key);
    if (hit !== undefined) return Promise.resolve(hit);
    let p = this.inflight.get(key);
    if (!p) {
      const epoch = this.epoch;
      // wait for the enricher's batch BEFORE taking one of the few slots: a slow or paused batch must not starve other cards
      p = this.settle(place)
        .then((fresh) => (fresh === undefined || epoch !== this.epoch ? undefined : this.schedule(() => this.lookup(fresh, width))))
        .then((r) => {
        this.inflight.delete(key);
        // a failed lookup (undefined) is not cached: it is retried on the next request
        if (r !== undefined) {
          this.mem.set(key, r);
          if (r && r.kind && (r as Entry & { provisional?: true }).provisional) this.retryAt.set(key, Date.now() + RETRY_MS);
          else this.retryAt.delete(key);
          this.save();
        }
        return r ?? null;
      });
      this.inflight.set(key, p as Promise<Entry>);
    }
    return p as Promise<Entry>;
  }

  /** A photo the place already carries (enrichment, Discover): no provider lookup. */
  private ownPhoto(place: Place, width: number): PlacePhoto | null {
    const ref = place.photos?.[0];
    if (!ref) return null;
    const prov = this.opts.provider();
    try {
      const u = prov.photoUrl?.(ref, width) ?? prov.photoDataUrl?.(ref, width) ?? null;
      return u ? withMeta({ url: u, ...(place.photoCredits?.[0] ? { credit: place.photoCredits[0] } : {}) }, place.photoMeta?.[0]) : null;
    } catch {
      return null;
    }
  }

  /** The place once the enricher's pending batch for it is over (as is when none is pending); undefined = lookups went off. */
  private async settle(place: Place): Promise<Place | undefined> {
    const waiting = this.opts.batch?.(place);
    if (!waiting) return place;
    try {
      return await waiting;
    } catch {
      return undefined;
    }
  }

  private schedule<T>(job: () => Promise<T>): Promise<T | undefined> {
    return new Promise<T | undefined>((resolve) => {
      const run = (): void => {
        this.running++;
        this.peak = Math.max(this.peak, this.running);
        this.lookups++;
        void job().then((v) => {
          this.running--;
          resolve(v);
          this.queue.shift()?.run();
        });
      };
      if (this.running < this.limit) run();
      else this.queue.push({ run, drop: () => resolve(undefined) });
    });
  }

  /** undefined = lookup failed (not cached), null = the place has no photo. */
  private async lookup(place: Place, width: number): Promise<Entry | undefined> {
    const epoch = this.epoch;
    const prov = this.opts.provider();
    const url = (ref: string): string | null => {
      try {
        return prov.photoUrl?.(ref, width) ?? prov.photoDataUrl?.(ref, width) ?? null;
      } catch {
        return null;
      }
    };
    try {
      if (!this.allowed || epoch !== this.epoch) return undefined;
      let ref = place.photos?.[0];
      let credit: string | undefined = place.photoCredits?.[0];
      let meta: PhotoMeta | undefined = place.photoMeta?.[0];
      if (!ref) {
        const d = await prov.details({
          ...(place.cid ? { cid: place.cid } : {}),
          ...(place.ftid ? { ftid: place.ftid } : {}),
          ...(place.googlePlaceId ? { placeId: place.googlePlaceId } : {}),
          name: place.name,
          ...(place.coords ? { lat: place.coords.lat, lng: place.coords.lng } : {}),
        });
        if (!this.allowed || epoch !== this.epoch) return undefined;
        ref = d?.photos?.[0];
        credit = d?.photoCredits?.[0];
        meta = d?.photoMeta?.[0];
      }
      // nothing from Wikidata / Wikipedia: Commons GeoSearch, Openverse, then an aerial view (once the enricher is done with the place)
      if (!ref && place.coords && prov.fallbackPhotos && (this.opts.final?.(place) ?? true)) {
        const fb = await prov.fallbackPhotos(fallbackItem(place), { aerial: this.aerialOn, width: Math.max(width, 480) });
        if (!this.allowed || epoch !== this.epoch) return undefined;
        const m = fb.photoMeta[0];
        if (m) {
          const e: Entry & { provisional?: true } = withMeta({ url: m.url.startsWith('https://commons.wikimedia.org/') ? (prov.photoUrl?.(m.url, width) ?? m.url) : m.url }, m);
          if (fb.incomplete) e.provisional = true;
          return e;
        }
        return fb.incomplete ? undefined : null;
      }
      // an empty answer is final only when nothing is going to fill the place in later (else it is asked again)
      if (!ref) return (this.opts.final?.(place) ?? true) ? null : undefined;
      const u = url(ref);
      return u ? withMeta({ url: u, ...(credit ? { credit } : {}) }, meta) : null;
    } catch {
      return undefined;
    }
  }
}

const countryName = (cc: string | undefined): string | undefined => {
  try {
    return cc ? new Intl.DisplayNames(['en'], { type: 'region' }).of(cc) : undefined;
  } catch {
    return undefined;
  }
};

/** What the fallback chain needs to know about a place. */
export function fallbackItem(p: Place): PhotoItem {
  const c = p.coords as NonNullable<Place['coords']>;
  const country = countryName(p.countryCode);
  return { id: p.id, name: p.name, lat: c.lat, lng: c.lng, category: p.category, ...(p.city && p.city !== 'Elsewhere' ? { city: p.city } : {}), ...(country ? { country } : {}) };
}

export const photoService = new PhotoService({
  provider: getPlacesProvider,
  batch: (p) => batchSettled(p),
  final: (p) => detailsFinal(p),
  storage: typeof sessionStorage === 'undefined' ? null : sessionStorage,
});

/**
 * Photo of a place at the given width: null until known or when there is none (show the placeholder).
 * Pass `enabled=false` until the element is on screen so only visible cards trigger lookups.
 */
export function usePlacePhoto(place: Place, width: number, enabled = true): PlacePhoto | null {
  const [, bump] = useState(0);
  const aerial = useStore((s) => s.aerialViews); // switching aerial views on / off asks again
  const cached = photoService.peekEntry(place, width);
  useEffect(() => {
    if (!enabled || photoService.peekEntry(place, width) !== undefined) return;
    let live = true;
    void photoService.request(place, width).then(() => live && bump((n) => n + 1));
    return () => {
      live = false;
    };
  }, [place.id, place.photos?.[0], width, enabled, aerial]);
  return cached ?? null;
}

onLookupsClosed(() => photoService.halt());
