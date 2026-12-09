import type { Mode, TravelMatrix } from '@detour/shared';
import { ProviderError } from '../core';
import { pairsViaMatrix } from './shared';
import type { PairQuery, PairResult, RouteResult, RoutingNode, RoutingProvider } from './types';

export interface FallbackOptions {
  /** Display names, same order as the providers (default: provider.name, else "provider N"). */
  names?: string[];
  /** How long a failed provider is skipped (default 5 min). */
  cooldownMs?: number;
  now?: () => number;
  /** Called when the answering provider changes (including the first success after a failover). */
  onSwitch?: (name: string, previous: string | undefined) => void;
}

/**
 * Ordered failover over several RoutingProviders. A failing provider (network error or
 * ProviderError) sits out for `cooldownMs`; the last working one is tried first next time.
 * One call is always answered by a single provider (matrices are never mixed). When every
 * provider is cooling down, the one whose cooldown ends first is probed, so an outage never
 * wedges longer than one cooldown. Input-validation errors (400 bad_request) are rethrown
 * without penalising the provider. If all fail, the last error is thrown.
 */
export class FallbackRouting implements RoutingProvider {
  onSwitch?: (name: string, previous: string | undefined) => void;
  private names: string[];
  private cooldownMs: number;
  private now: () => number;
  private until: number[];
  private good = 0;
  private current: string | undefined;

  constructor(
    private providers: RoutingProvider[],
    opts: FallbackOptions = {},
  ) {
    if (providers.length === 0) throw new Error('FallbackRouting needs at least one provider');
    this.names = providers.map((p, i) => opts.names?.[i] ?? (p as { name?: string }).name ?? `provider ${i + 1}`);
    this.cooldownMs = opts.cooldownMs ?? 5 * 60_000;
    this.now = opts.now ?? Date.now;
    this.onSwitch = opts.onSwitch;
    this.until = providers.map(() => 0);
  }

  /** Name of the provider that answered last (initially the first). */
  get activeName(): string {
    return this.current ?? this.names[this.good] ?? '';
  }

  private order(): number[] {
    const t = this.now();
    const all = this.providers.map((_, i) => i);
    const sorted = [this.good, ...all.filter((i) => i !== this.good)];
    const healthy = sorted.filter((i) => (this.until[i] ?? 0) <= t);
    if (healthy.length) return healthy;
    // everything cooling down: probe the one that recovers first
    return [all.reduce((a, b) => ((this.until[b] ?? 0) < (this.until[a] ?? 0) ? b : a))];
  }

  private async run<T>(fn: (p: RoutingProvider) => Promise<T>): Promise<T> {
    let last: unknown;
    for (const i of this.order()) {
      try {
        const v = await fn(this.providers[i]!);
        this.good = i;
        this.until[i] = 0;
        const name = this.names[i]!;
        if (name !== this.current) {
          const prev = this.current;
          this.current = name;
          this.onSwitch?.(name, prev);
        }
        return v;
      } catch (e) {
        if (e instanceof ProviderError && e.status === 400 && e.code === 'bad_request') throw e;
        this.until[i] = this.now() + this.cooldownMs;
        last = e;
      }
    }
    throw last;
  }

  matrix(nodes: RoutingNode[]): Promise<TravelMatrix> {
    return this.run((p) => p.matrix(nodes));
  }

  pairs(queries: PairQuery[]): Promise<PairResult[]> {
    return this.run((p) => (p.pairs ? p.pairs(queries) : pairsViaMatrix(p, queries)));
  }

  route(mode: Mode, points: [number, number][]): Promise<RouteResult> {
    return this.run((p) => p.route(mode, points));
  }
}
