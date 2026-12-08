import type { FxResponse } from '@detour/shared/src/api';
import { cached, HOUR, ProviderError, resolveDeps, upstreamJson, type ProviderDeps } from './core';

/** Frankfurter exchange rates (keyless, CORS-enabled). Cached 12 h. */
export function createFx(deps: ProviderDeps = {}): { rates(base: string): Promise<FxResponse> } {
  const { fetch, cache } = resolveDeps(deps);
  return {
    async rates(rawBase) {
      const base = rawBase.toUpperCase();
      if (!/^[A-Z]{3}$/.test(base)) throw new ProviderError(400, 'bad_request', 'base must be a 3-letter currency code');
      return cached<FxResponse>(cache, `fx:${base}`, 12 * HOUR, async () => {
        const r = await upstreamJson<Partial<FxResponse>>(
          fetch,
          'Exchange-rate service',
          `https://api.frankfurter.dev/v1/latest?base=${base}`,
        );
        if (!r.rates || typeof r.rates !== 'object' || typeof r.date !== 'string') {
          throw new ProviderError(502, 'upstream_error', 'Exchange-rate service returned an invalid response');
        }
        return { base, date: r.date, rates: r.rates };
      });
    },
  };
}
