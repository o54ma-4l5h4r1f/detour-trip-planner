/**
 * Runtime-agnostic plumbing: injected fetch + cache, errors, hashing.
 * Only web-standard APIs (fetch, URL, crypto.subtle, TextEncoder, btoa) are used.
 */

export interface KeyValueCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export interface ProviderDeps {
  /** Defaults to the global fetch, resolved at call time. */
  fetch?: typeof fetch;
  /** Defaults to a private in-memory cache. */
  cache?: KeyValueCache;
}

export const HOUR = 3600;
export const DAY = 86400;

/** Simple in-memory TTL cache (default cache, also handy in tests). */
export class MemoryCache implements KeyValueCache {
  private map = new Map<string, { value: string; expiresAt: number }>();
  /** Last TTL passed to put(), by key (diagnostics/tests). */
  ttls = new Map<string, number>();
  async get(key: string): Promise<string | null> {
    const e = this.map.get(key);
    if (!e) return null;
    if (e.expiresAt <= Date.now()) {
      this.map.delete(key);
      return null;
    }
    return e.value;
  }
  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.ttls.set(key, ttlSeconds);
    this.map.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }
}

export interface Resolved {
  fetch: typeof fetch;
  cache: KeyValueCache;
}
export function resolveDeps(deps: ProviderDeps = {}): Resolved {
  return {
    fetch: deps.fetch ?? ((input, init) => globalThis.fetch(input, init)),
    cache: deps.cache ?? new MemoryCache(),
  };
}

/** Error with an HTTP-ish status so hosts (worker) can map it directly. */
export class ProviderError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

/** Read-through JSON cache. Errors are never cached; null/undefined results are not cached. */
export async function cached<T>(
  cache: KeyValueCache,
  key: string,
  ttlSec: number,
  fn: () => Promise<T>,
): Promise<T> {
  const hit = await cache.get(key);
  if (hit !== null) {
    try {
      const v = JSON.parse(hit) as T;
      if (v !== null && v !== undefined) return v;
    } catch {
      /* corrupt entry: refetch */
    }
  }
  const value = await fn();
  if (value !== null && value !== undefined) await cache.put(key, JSON.stringify(value), ttlSec);
  return value;
}

export async function peek<T>(cache: KeyValueCache, key: string): Promise<T | null> {
  const hit = await cache.get(key);
  if (hit === null) return null;
  try {
    return JSON.parse(hit) as T;
  } catch {
    return null;
  }
}

/**
 * Fetch + parse JSON. Failures become a generic 502 ProviderError: the URL (which could
 * carry a key) and the upstream body are never echoed.
 */
export async function upstreamJson<T>(
  f: typeof fetch,
  label: string,
  url: string,
  init?: RequestInit,
): Promise<T> {
  let res: Response;
  try {
    res = await f(url, init);
  } catch {
    throw new ProviderError(502, 'upstream_error', `${label} is unreachable`);
  }
  if (!res.ok) throw new ProviderError(502, 'upstream_error', `${label} returned HTTP ${res.status}`);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ProviderError(502, 'upstream_error', `${label} returned an invalid response`);
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const round = (n: number, decimals: number): number => {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};

/** Fixed-decimal string so -0 and float noise do not split cache keys. */
export const coordKey = (n: number, decimals: number): string => {
  const s = round(n, decimals).toFixed(decimals);
  return s === `-${(0).toFixed(decimals)}` ? (0).toFixed(decimals) : s;
};

/** 32-bit FNV-1a. */
export function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomId128(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}
