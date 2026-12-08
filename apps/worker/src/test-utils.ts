import type { Env } from './env';

/** In-memory KV with TTL support (just the methods the worker uses). */
export class FakeKV {
  store = new Map<string, { value: string; expiresAt: number | null; ttl: number | null }>();
  now = Date.now;

  async get(key: string, type?: 'text' | 'json'): Promise<unknown> {
    const e = this.store.get(key);
    if (!e) return null;
    if (e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.store.delete(key);
      return null;
    }
    return type === 'json' ? JSON.parse(e.value) : e.value;
  }
  async put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void> {
    const ttl = opts?.expirationTtl ?? null;
    this.store.set(key, { value, ttl, expiresAt: ttl === null ? null : this.now() + ttl * 1000 });
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

export function makeEnv(extra: Partial<Env> = {}): Env & { CACHE: FakeKV & KVNamespace; SHARES: FakeKV & KVNamespace } {
  return {
    CACHE: new FakeKV() as unknown as FakeKV & KVNamespace,
    SHARES: new FakeKV() as unknown as FakeKV & KVNamespace,
    PLACES_PROVIDER: 'mock',
    ...extra,
  } as Env & { CACHE: FakeKV & KVNamespace; SHARES: FakeKV & KVNamespace };
}

export const post = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

// Tests read JSON bodies loosely.
declare global {
  interface Response {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json(): Promise<any>;
  }
}
