/**
 * Minimal Overpass API client for browsers: POST `data=` (a CORS "simple" request, no preflight),
 * mirror rotation with backoff, per-mirror serialisation (1 in flight, >= gapMs between requests),
 * in-flight dedupe and caching through KeyValueCache.
 */
import { cached, DAY, HOUR, ProviderError, resolveDeps, sha256Hex, type KeyValueCache, type ProviderDeps } from '../core';
import type { OsmElement } from './match';

/**
 * Measured 2026-12 (CORS `*` on all of them): private.coffee answers intermittently (load balanced, some backends
 * return HTTP 200 + an HTML runtime error), overpass-api.de is the reference server but answers 502 "at capacity"
 * under load and bans abusive IPs, kumi.systems returned 200 + HTML runtime error (DB socket down). maps.mail.ru
 * (a Russian company's server, slow) was dropped on purpose: personal place lists should not go there. The client therefore validates the JSON body, not only the status, and retries
 * across mirrors. Node callers (tests, worker) must send a real User-Agent: UA-less requests get 429/403.
 */
export const OVERPASS_MIRRORS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
] as const;

export const TTL_DETAILS = 30 * DAY;
export const TTL_NEARBY = 24 * HOUR;

export interface OverpassOptions extends ProviderDeps {
  mirrors?: readonly string[];
  /** Minimum gap between requests to the same mirror (default 1000 ms). */
  gapMs?: number;
  /** First backoff after a failed attempt (default 600 ms, doubles). */
  backoffMs?: number;
  /** Total attempts per query across mirrors (default 2 x mirrors). */
  maxAttempts?: number;
  /** Abort a single request after this long (default 30 s). */
  timeoutMs?: number;
  /** Extra request headers, e.g. `User-Agent` when running in Node (browsers set their own). */
  headers?: Record<string, string>;
  /** Test hook. */
  sleep?: (ms: number) => Promise<void>;
}

interface MirrorState {
  url: string;
  chain: Promise<unknown>;
  lastAt: number;
  /** Do not prefer this mirror before this time. */
  coolUntil: number;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Collapse whitespace so equivalent queries share cache entries and in-flight requests. */
export const normaliseQuery = (q: string): string => q.replace(/\s+/g, ' ').trim();

export class OverpassClient {
  private f: typeof fetch;
  private cache: KeyValueCache;
  private mirrors: MirrorState[];
  private gapMs: number;
  private backoffMs: number;
  private maxAttempts: number;
  private sleep: (ms: number) => Promise<void>;
  private timeoutMs: number;
  private headers: Record<string, string>;
  private inflight = new Map<string, Promise<OsmElement[]>>();
  /** Requests actually sent upstream (diagnostics/tests). */
  requests = 0;

  constructor(opts: OverpassOptions = {}) {
    const r = resolveDeps(opts);
    this.f = r.fetch;
    this.cache = r.cache;
    this.mirrors = (opts.mirrors ?? OVERPASS_MIRRORS).map((url) => ({ url, chain: Promise.resolve(), lastAt: 0, coolUntil: 0 }));
    this.gapMs = opts.gapMs ?? 1000;
    this.backoffMs = opts.backoffMs ?? 600;
    this.maxAttempts = opts.maxAttempts ?? Math.max(2, this.mirrors.length * 2);
    this.sleep = opts.sleep ?? realSleep;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.headers = opts.headers ?? {};
  }

  /** Run an Overpass QL query (the `[out:json]` header is prepended when missing). */
  async query(ql: string, ttlSec: number, signal?: AbortSignal): Promise<OsmElement[]> {
    let q = normaliseQuery(ql);
    if (!q.startsWith('[out:json]')) q = `[out:json][timeout:20];${q}`;
    const key = `osm:op:${(await sha256Hex(q)).slice(0, 40)}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const p = cached(this.cache, key, ttlSec, () => this.send(q, signal)).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }


  private async send(q: string, signal?: AbortSignal): Promise<OsmElement[]> {
    let lastStatus = 0;
    let delay = this.backoffMs;
    const tried = new Map<string, number>();
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
      // least-tried first; mirrors that failed recently count as two extra tries (stable sort keeps list order)
      const now = Date.now();
      const cost = (x: MirrorState): number => (tried.get(x.url) ?? 0) + (x.coolUntil > now ? 2 : 0);
      const m = [...this.mirrors].sort((a, b) => cost(a) - cost(b))[0];
      if (!m) break;
      tried.set(m.url, (tried.get(m.url) ?? 0) + 1);
      try {
        return await this.once(m, q, signal);
      } catch (err) {
        if (err instanceof ProviderError && err.code === 'bad_request') throw err;
        if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
        lastStatus = err instanceof ProviderError ? err.status : 0;
        const status = err instanceof HttpFail ? err.http : 0;
        m.coolUntil = Date.now() + (status === 403 ? 10 * 60_000 : status === 429 ? 60_000 : 20_000);
        if (attempt < this.maxAttempts - 1) {
          await this.sleep(delay);
          delay = Math.min(delay * 2, 8000);
        }
      }
    }
    throw new ProviderError(502, 'upstream_error', `Overpass is unavailable${lastStatus ? ` (HTTP ${lastStatus})` : ''}`);
  }

  /** One request to one mirror, serialised per mirror with a minimum gap. */
  private once(m: MirrorState, q: string, signal?: AbortSignal): Promise<OsmElement[]> {
    const run = m.chain.then(async () => {
      const wait = m.lastAt + this.gapMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      if (signal?.aborted) throw new ProviderError(499, 'aborted', 'Request aborted');
      this.requests++;
      try {
        let res: Response;
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), this.timeoutMs);
        const onAbort = (): void => timeout.abort();
        signal?.addEventListener('abort', onAbort);
        try {
          res = await this.f(m.url, {
            method: 'POST',
            body: new URLSearchParams({ data: q }),
            headers: { Accept: 'application/json', ...this.headers },
            signal: timeout.signal,
          });
        } catch {
          throw new HttpFail(0);
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
        }
        if (res.status === 400) throw new ProviderError(400, 'bad_request', 'Overpass rejected the query');
        if (!res.ok) throw new HttpFail(res.status);
        let body: { elements?: unknown; remark?: string };
        try {
          body = (await res.json()) as typeof body;
        } catch {
          throw new HttpFail(200); // HTML error page with a 200
        }
        if (!Array.isArray(body.elements)) throw new HttpFail(200);
        if (body.elements.length === 0 && /runtime error|timed out|out of memory/i.test(body.remark ?? '')) throw new HttpFail(504);
        return body.elements as OsmElement[];
      } finally {
        m.lastAt = Date.now();
      }
    });
    m.chain = run.catch(() => undefined);
    return run;
  }
}

class HttpFail extends ProviderError {
  constructor(public http: number) {
    super(http || 502, 'upstream_error', `Overpass mirror failed (${http || 'network'})`);
  }
}
