/**
 * Background enrichment of saved places: OpenStreetMap types / opening hours / visit lengths, city names
 * from reverse geocoding, and map positions for places Google exported by name only.
 *
 * Three independent tracks (each cancellable and resumable, each recording a per-place status through the
 * host, which persists it):
 *   details   - provider.detailsBatch in batches of `batchSize`; ONE batch in flight at a time (Overpass is slow)
 *   resolved  - name-only places, a few at a time (Nominatim search through the shared 1 req/s queue)
 *   city      - reverse geocoding (same shared queue). It yields to `resolved`, and non-selected places are
 *               only looked up once nothing else has work ("idle").
 * Privacy: nothing is looked up before a country is selected; `details` and `city` only cover places inside the selected
 * countries/cities (plus places located by name on request); `resolved` only works on places the user asked for
 * (`requestResolve`); and `setEnabled(false)` (the user's switch, or ?enrich=off) stops every request.
 * Priority inside a track: places of the selected scope nearest to the first stay (or the scope's centre).
 * Failure: exponential back-off per track, hard cap `maxRetries` consecutive failures, then the track stops
 * until `retryNow()`. The tab being hidden for `hiddenStopMs` aborts all work until it is visible again.
 *
 * This module never touches the store: results go through `host.apply` (see state/store.ts applyEnrichment,
 * which also decides replan-vs-reschedule) and the host's state is re-read before every batch.
 */
import { haversineM, type LatLng, type Place, type PlaceDetails, type PlaceRef, type ReverseGeocode } from '@detour/shared';
import { biasCountries, needsCity, type EnrichBatch, type EnrichMap, type Track } from '../lib/enrichMerge';
import { anyCountry, inSelection } from '../state/selectors';

/** One streamed answer for the place at `index` of the batch (the provider's DetailsUpdate, narrowed). */
export interface DetailsUpdateLite {
  index: number;
  place: PlaceDetails | null;
  /** False while a later path may still improve it. */
  final: boolean;
}
export interface DetailsRunOptions {
  signal?: AbortSignal;
  photos?: boolean;
  /** Called per place as it resolves (possibly several times); the returned array still holds the final answers. */
  onPlace?: (u: DetailsUpdateLite) => void;
  /** Photo width in the URLs (cards show them at about 2x their size). */
  width?: number;
}
export interface EnrichProvider {
  detailsBatch(refs: readonly PlaceRef[], opts: DetailsRunOptions): Promise<(PlaceDetails | null)[]>;
}
export interface EnrichGeocoder {
  reverseBatch(
    points: Array<{ id: string; lat: number; lng: number }>,
    maxResolve?: number,
  ): Promise<{ results: Record<string, ReverseGeocode>; pending: string[] }>;
}
export interface EnrichSnapshot {
  places: Place[];
  unresolved: Place[];
  enrich: EnrichMap;
  countries: Record<string, boolean>;
  cities: Record<string, boolean>;
  stays: Array<{ coords: LatLng }>;
}
export interface EnrichHost {
  get(): EnrichSnapshot;
  apply(batch: EnrichBatch): void;
}

export interface EnrichConfig {
  /** Places per details batch (nearest first; the provider clusters them into a few Wikidata queries). */
  batchSize: number;
  /** A streamed result reaches the store at most this often (ms), so the UI fills in without a write per place. */
  flushMs: number;
  resolveBatch: number;
  cityBatch: number;
  /** First back-off; doubles per consecutive failure up to `backoffMaxMs`. */
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Consecutive failures after which a track stops until retryNow(). */
  maxRetries: number;
  /** Hidden this long -> abort all work until visible again. */
  hiddenStopMs: number;
}
export const DEFAULT_CONFIG: EnrichConfig = {
  batchSize: 30,
  flushMs: 250,
  resolveBatch: 4,
  cityBatch: 6,
  backoffBaseMs: 4000,
  backoffMaxMs: 60_000,
  maxRetries: 3,
  hiddenStopMs: 60_000,
};

export type TrackState = 'idle' | 'working' | 'backoff' | 'stopped';
export interface RuntimeStatus {
  paused: boolean;
  /** Hidden-tab stop is active. */
  hidden: boolean;
  /** Lookups are switched off (the user's choice or the link): no request is made. */
  disabled: boolean;
  tracks: Record<Track, TrackState>;
  /** Some track has failed at least once in a row (service busy). */
  failing: boolean;
  /** Epoch ms of the next automatic retry while failing, else 0. */
  retryAt: number;
  /** Bumped on every change (cheap snapshot identity for useSyncExternalStore). */
  version: number;
}

const DONE = (s: string | undefined): boolean => s === 'done' || s === 'none';

/** What the status line shows: counts for the current selection (truthful: only what the data says). */
export interface Progress {
  /** Mapped places in the selection. */
  scope: number;
  /** ... of which already looked up (matched or not). */
  scopeDone: number;
  /** ... with a confident OpenStreetMap match. */
  matched: number;
  /** ... with known opening hours. */
  withHours: number;
  /** Name-only places: found on the map / total (found + still unresolved). */
  nameFound: number;
  nameTotal: number;
  /** Places whose city is still a guess and the lookups that finished. */
  cityTodo: number;
  cityDone: number;
}

export function progressOf(s: Pick<EnrichSnapshot, 'places' | 'unresolved' | 'enrich' | 'countries' | 'cities'>): Progress {
  const scope = s.places.filter((p) => p.coords && inScope(s, p));
  const found = s.places.filter((p) => p.coordsSource === 'lookup' && p.source !== 'discover').length;
  const cityRows = s.places.filter((p) => s.enrich[p.id]?.city);
  return {
    scope: scope.length,
    scopeDone: scope.filter((p) => DONE(s.enrich[p.id]?.details)).length,
    matched: scope.filter((p) => s.enrich[p.id]?.details === 'done').length,
    withHours: scope.filter((p) => s.enrich[p.id]?.details === 'done' && !!p.hours).length,
    nameFound: found,
    nameTotal: found + s.unresolved.length,
    cityTodo: s.places.filter((p) => needsCity(p) && !DONE(s.enrich[p.id]?.city)).length,
    cityDone: cityRows.filter((p) => DONE(s.enrich[p.id]?.city)).length,
  };
}

/** True when a batch result means the service did not answer (retry later). */
class Failure extends Error {}

const TRACKS: Track[] = ['details', 'resolved', 'city'];

/** Selection ignoring the type filter: which places the user is planning with. */
export const inScope = (s: Pick<EnrichSnapshot, 'countries' | 'cities'>, p: Place): boolean =>
  anyCountry(s) && inSelection({ places: [], countries: s.countries, cities: s.cities, cats: {} }, p);

export class Enricher {
  private cfg: EnrichConfig;
  private ctrl = new AbortController();
  private started = false;
  private stopped = false;
  private paused = false;
  private hidden = false;
  private enabled = true;
  /** Name searches the user asked for may run even while the general lookups wait for the notice. */
  private resolveEnabled = false;
  /** Name-only places the user asked to locate (by id). */
  private wanted = new Set<string>();
  private hiddenTimer: ReturnType<typeof setTimeout> | undefined;
  private wake: Record<Track, (() => void) | null> = { details: null, resolved: null, city: null };
  private fails: Record<Track, number> = { details: 0, resolved: 0, city: 0 };
  private state: Record<Track, TrackState> = { details: 'idle', resolved: 'idle', city: 'idle' };
  private retryAt = 0;
  private listeners = new Set<() => void>();
  private snap: RuntimeStatus;
  /** Provider batches started (diagnostics / tests). */
  batches = 0;
  /** Highest number of batches that ran at the same time per track (tests: politeness). */
  peak: Record<Track, number> = { details: 0, resolved: 0, city: 0 };
  private inflight: Record<Track, number> = { details: 0, resolved: 0, city: 0 };

  constructor(
    private host: EnrichHost,
    private provider: EnrichProvider,
    private geocoder: EnrichGeocoder,
    cfg: Partial<EnrichConfig> = {},
  ) {
    this.cfg = { ...DEFAULT_CONFIG, ...cfg };
    this.snap = this.build(0);
  }

  // ───────────── public control ─────────────

  /** Start (or resume after stop()) all tracks. Idempotent. */
  start(): void {
    if (this.stopped) {
      this.stopped = false;
      this.ctrl = new AbortController();
      this.started = false;
    }
    if (this.started) return this.poke();
    this.started = true;
    for (const t of TRACKS) void this.loop(t);
  }

  /** The user's switch: when off nothing is requested and what is in flight is aborted. */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    if (!on) this.abortInflight();
    this.notify();
    if (on) this.poke();
  }

  /** Explicit by-name searches (requestResolve) are allowed: the switch is on, but the notice need not be answered. */
  setResolveEnabled(on: boolean): void {
    if (on === this.resolveEnabled) return;
    this.resolveEnabled = on;
    if (!on && !this.enabled) this.abortInflight();
    this.notify();
    if (on) this.poke();
  }

  /** "Find these on the map": look up the given name-only places (all of them when no ids are given). */
  requestResolve(ids?: readonly string[]): void {
    const s = this.host.get();
    for (const p of s.unresolved) if (!ids || ids.includes(p.id)) this.wanted.add(p.id);
    for (const t of TRACKS) if (this.state[t] === 'stopped') this.wake[t]?.();
    this.poke();
  }

  /** Take names back that `requestResolve` queued but the loop has not started (pause / stop). */
  cancelResolve(ids: readonly string[]): void {
    for (const id of ids) this.wanted.delete(id);
  }

  /** Abort everything in flight and end the loops (new import, start over). */
  stop(): void {
    this.wanted.clear();
    this.stopped = true;
    this.started = false;
    this.ctrl.abort();
    clearTimeout(this.hiddenTimer);
    for (const t of TRACKS) {
      this.fails[t] = 0;
      this.state[t] = 'idle';
      this.wake[t]?.();
    }
    this.retryAt = 0;
    this.notify();
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.abortInflight();
    this.notify();
  }
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.notify();
    this.poke();
  }
  /** "Retry now": clear failures and back-off, run again immediately. */
  retryNow(): void {
    for (const t of TRACKS) this.fails[t] = 0;
    this.retryAt = 0;
    this.paused = false;
    this.abortInflight(); // cuts a back-off sleep short
    this.notify();
    for (const t of TRACKS) if (this.state[t] === 'stopped') this.wake[t]?.();
    this.poke();
  }
  /** The selection / data changed: idle tracks look for new work; a sleeping back-off is left alone. */
  poke(): void {
    for (const t of TRACKS) if (this.state[t] === 'idle') this.wake[t]?.();
  }
  /** Tab visibility: after `hiddenStopMs` hidden everything is aborted; visible again resumes. */
  setHidden(hidden: boolean): void {
    if (hidden === (this.hiddenTimer !== undefined) && hidden) return;
    clearTimeout(this.hiddenTimer);
    this.hiddenTimer = undefined;
    if (hidden) {
      this.hiddenTimer = setTimeout(() => {
        this.hidden = true;
        this.abortInflight();
        this.notify();
      }, this.cfg.hiddenStopMs);
    } else if (this.hidden) {
      this.hidden = false;
      this.notify();
      this.poke();
    }
  }

  getStatus = (): RuntimeStatus => this.snap;
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };

  /** What each track would still do for the current state (counts of places). */
  pending(): Record<Track, number> {
    const s = this.host.get();
    return { details: this.nextDetails(s).length, resolved: this.nextResolve(s).length, city: this.nextCity(s).length };
  }

  // ───────────── queue ─────────────

  private anchor(s: EnrichSnapshot, scope: Place[]): LatLng | null {
    const st = s.stays[0]?.coords;
    if (st) return st;
    const pts = scope.filter((p) => p.coords).map((p) => p.coords as LatLng);
    if (pts.length === 0) return null;
    return { lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length, lng: pts.reduce((a, p) => a + p.lng, 0) / pts.length };
  }

  private byDistance(s: EnrichSnapshot, list: Place[], scope: Place[]): Place[] {
    const a = this.anchor(s, scope);
    if (!a) return list;
    const d = (p: Place): number => (p.coords ? haversineM(a, p.coords) : Infinity);
    return [...list].sort((x, y) => d(x) - d(y));
  }

  private nextDetails(s: EnrichSnapshot): Place[] {
    // places the user added from Discover already carry their provider details: nothing to ask again
    const scope = s.places.filter((p) => p.coords && inScope(s, p) && p.source !== 'discover');
    return this.byDistance(
      s,
      scope.filter((p) => !DONE(s.enrich[p.id]?.details)),
      scope,
    );
  }

  private nextResolve(s: EnrichSnapshot): Place[] {
    // only what the user asked for; places of a selected country first, then the rest in file order
    const todo = s.unresolved.filter((p) => this.wanted.has(p.id) && !DONE(s.enrich[p.id]?.resolved));
    const sel = (p: Place): number => (p.countryCode && s.countries[p.countryCode] ? 0 : 1);
    return [...todo].sort((a, b) => sel(a) - sel(b));
  }

  /** City names only for places inside the selection and for places found by name on request: never the whole import. */
  private nextCity(s: EnrichSnapshot): Place[] {
    const todo = s.places.filter((p) => p.source !== 'discover' && needsCity(p) && !DONE(s.enrich[p.id]?.city));
    const scope = s.places.filter((p) => p.coords && inScope(s, p));
    const rank = (p: Place): number => (p.coordsSource === 'lookup' ? 0 : inScope(s, p) ? 1 : 2);
    const picked = todo.filter((p) => rank(p) < 2);
    return [...picked].sort((a, b) => rank(a) - rank(b) || this.dist(s, scope, a) - this.dist(s, scope, b));
  }
  private dist(s: EnrichSnapshot, scope: Place[], p: Place): number {
    const a = this.anchor(s, scope);
    return a && p.coords ? haversineM(a, p.coords) : 0;
  }

  // ───────────── loop ─────────────

  private blocked(t: Track): boolean {
    return this.paused || this.hidden || !(t === 'resolved' ? this.enabled || this.resolveEnabled : this.enabled);
  }

  private abortInflight(): void {
    this.ctrl.abort();
    this.ctrl = new AbortController();
  }

  private setState(t: Track, v: TrackState): void {
    if (this.state[t] === v) return;
    this.state[t] = v;
    this.notify();
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener('abort', done);
    });
  }

  private waitForWork(t: Track): Promise<void> {
    return new Promise((resolve) => {
      this.wake[t] = () => {
        this.wake[t] = null;
        resolve();
      };
    });
  }

  private async loop(t: Track): Promise<void> {
    while (!this.stopped) {
      if (this.blocked(t)) {
        this.setState(t, 'idle');
        await this.waitForWork(t);
        continue;
      }
      const signal = this.ctrl.signal;
      const batch = this.pick(t);
      if (batch.length === 0) {
        this.fails[t] = 0;
        this.setState(t, 'idle');
        await this.waitForWork(t);
        continue;
      }
      this.setState(t, 'working');
      this.inflight[t]++;
      this.peak[t] = Math.max(this.peak[t], this.inflight[t]);
      try {
        await this.run(t, batch, signal);
        this.fails[t] = 0;
        if (!this.anyFailing()) this.retryAt = 0;
        this.poke(); // the other tracks may have been waiting for this one
      } catch (err) {
        if (signal.aborted) {
          continue; // paused / hidden / stopped / retry-now (run() already cleared the pending marks)
        }
        void err;
        this.fails[t]++;
        if (this.fails[t] >= this.cfg.maxRetries) {
          this.setState(t, 'stopped');
          this.notify();
          await this.waitForWork(t); // retryNow() / resume() wake it
          this.fails[t] = 0;
          continue;
        }
        const delay = Math.min(this.cfg.backoffBaseMs * 2 ** (this.fails[t] - 1), this.cfg.backoffMaxMs);
        this.retryAt = Date.now() + delay;
        this.setState(t, 'backoff');
        const end = Date.now() + delay;
        if (end > Date.now()) await this.sleep(end - Date.now(), signal);
      } finally {
        this.inflight[t]--;
      }
    }
  }

  private anyFailing(): boolean {
    return TRACKS.some((t) => this.fails[t] > 0);
  }

  private pick(t: Track): Place[] {
    const s = this.host.get();
    if (t === 'details') return this.nextDetails(s).slice(0, this.cfg.batchSize);
    if (t === 'resolved') return this.nextResolve(s).slice(0, this.cfg.resolveBatch);
    // reverse geocoding shares Nominatim's single request slot with the name lookups: they go first
    if (this.nextResolve(s).length > 0 && this.state.resolved !== 'stopped' && this.state.resolved !== 'backoff') return [];
    return this.nextCity(s).slice(0, this.cfg.cityBatch);
  }

  private async run(t: Track, batch: Place[], signal: AbortSignal): Promise<void> {
    this.batches++;
    const ref = (p: Place): PlaceRef => {
      const r: PlaceRef = { name: p.name };
      if (p.coords) {
        r.lat = p.coords.lat;
        r.lng = p.coords.lng;
      }
      if (p.cid) r.cid = p.cid;
      if (p.ftid) r.ftid = p.ftid;
      // name-only places: search the user's own countries first (many names exist in several countries)
      if (t === 'resolved') {
        const cc = biasCountries(this.host.get().places);
        if (cc.length > 0) r.bias = { countryCodes: cc };
      }
      return r;
    };
    this.host.apply({ marks: batch.map((p) => ({ id: p.id, track: t, status: 'pending' as const })) });
    const clearPending = (): void =>
      this.host.apply({
        marks: batch
          .filter((p) => this.host.get().enrich[p.id]?.[t] === 'pending')
          .map((p) => ({ id: p.id, track: t, status: 'error' as const })),
      });
    try {
      if (t === 'details') {
        await this.runDetails(batch, ref, signal);
      } else if (t === 'resolved') {
        const out = await this.provider.detailsBatch(batch.map(ref), { signal });
        if (signal.aborted) throw new Failure('aborted');
        const rows = batch.map((p, i) => ({ id: p.id, d: out[i] ?? null }));
        // every place failing means the service is down, not "no match"
        if (rows.every((r) => r.d === null)) throw new Failure('no answer');
        this.host.apply({ resolved: rows });
        if (rows.some((r) => r.d === null)) throw new Failure('partial');
      } else {
        const res = await this.geocoder.reverseBatch(
          batch.map((p) => ({ id: p.id, lat: (p.coords as LatLng).lat, lng: (p.coords as LatLng).lng })),
          this.cfg.cityBatch,
        );
        if (signal.aborted) throw new Failure('aborted');
        const rows = batch.filter((p) => res.results[p.id]).map((p) => ({ id: p.id, geo: res.results[p.id] as ReverseGeocode }));
        if (rows.length === 0) throw new Failure('no answer');
        this.host.apply({ city: rows });
        if (rows.length < batch.length) throw new Failure('partial'); // the rest is retried after a back-off
      }
    } catch (e) {
      clearPending();
      throw e;
    }
  }

  /**
   * Saved places in scope: the provider streams per-place answers (Wikidata, then Wikipedia, then Nominatim, Overpass
   * as a silent bonus); they reach the store at most every `flushMs`, so types and photos appear progressively.
   * A provisional answer fills in data but leaves the status `pending`; the final array settles every place.
   */
  private async runDetails(batch: Place[], ref: (p: Place) => PlaceRef, signal: AbortSignal): Promise<void> {
    const rows = new Map<string, { id: string; d: PlaceDetails | null; final: boolean }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = (): void => {
      timer = undefined;
      if (rows.size === 0 || signal.aborted) return;
      const list = [...rows.values()];
      rows.clear();
      this.host.apply({ details: list });
    };
    const onPlace = (u: DetailsUpdateLite): void => {
      const p = batch[u.index];
      if (!p || signal.aborted) return;
      rows.set(p.id, { id: p.id, d: u.place, final: u.final });
      timer ??= setTimeout(flush, this.cfg.flushMs);
    };
    try {
      const out = await this.provider.detailsBatch(batch.map(ref), { signal, photos: true, onPlace, width: 640 });
      if (signal.aborted) throw new Failure('aborted');
      clearTimeout(timer);
      rows.clear();
      this.host.apply({ details: batch.map((p, i) => ({ id: p.id, d: out[i] ?? null, final: true })) });
    } finally {
      clearTimeout(timer);
    }
  }

  // ───────────── status ─────────────

  private build(version: number): RuntimeStatus {
    return {
      paused: this.paused,
      hidden: this.hidden,
      disabled: !this.enabled,
      tracks: { ...this.state },
      failing: this.anyFailing(),
      retryAt: this.retryAt,
      version,
    };
  }
  private notify(): void {
    this.snap = this.build(this.snap.version + 1);
    for (const l of this.listeners) l();
  }
}
