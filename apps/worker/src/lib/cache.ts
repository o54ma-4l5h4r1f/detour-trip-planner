import type { KeyValueCache } from '@detour/providers';

export const HOUR = 3600;
export const DAY = 86400;

/** KV requires expirationTtl >= 60. */
const ttlOf = (s: number): number => Math.max(60, Math.floor(s));

/** Adapts a Workers KV namespace to the providers' KeyValueCache. */
export function kvCache(kv: KVNamespace): KeyValueCache {
  return {
    get: (key) => kv.get(key),
    put: (key, value, ttl) => kv.put(key, value, { expirationTtl: ttlOf(ttl) }),
  };
}

/** Best-effort counter (KV is not atomic). Increments and returns the new count. */
export async function bump(kv: KVNamespace, key: string, ttlSec: number): Promise<number> {
  const next = (Number((await kv.get(key)) ?? '0') || 0) + 1;
  await kv.put(key, String(next), { expirationTtl: ttlOf(ttlSec) });
  return next;
}
