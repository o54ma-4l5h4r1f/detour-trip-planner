import { GooglePlacesProvider, MockPlacesProvider, type PlacesProvider } from '@detour/providers';
import type { Env } from '../env';
import { kvCache } from '../lib/cache';

export function getProvider(env: Env): PlacesProvider {
  if (env.PLACES_PROVIDER === 'google' && env.GOOGLE_PLACES_KEY) {
    const cap = Number(env.GOOGLE_DAILY_CAP ?? '500');
    return new GooglePlacesProvider({
      apiKey: env.GOOGLE_PLACES_KEY,
      dailyCap: Number.isFinite(cap) ? cap : 500,
      cache: kvCache(env.CACHE),
    });
  }
  return new MockPlacesProvider();
}
