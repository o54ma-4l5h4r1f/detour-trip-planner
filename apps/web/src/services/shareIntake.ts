/** A trip arriving in the URL fragment (`#t=...`): decoded and validated here, opened only after the user agrees. */
import { useSyncExternalStore } from 'react';
import { tripSummary, TripFileError, type ParsedTrip } from '../lib/tripFile';
import { useStore } from '../state/store';

export type Intake =
  | { status: 'decoding' }
  | { status: 'ready'; trip: ParsedTrip; summary: { places: number; days: number; city: string } }
  | { status: 'error'; message: string }
  | null;

let current: Intake = null;
const listeners = new Set<() => void>();
const set = (i: Intake): void => {
  current = i;
  for (const l of listeners) l();
};
let seq = 0;

export const getIntake = (): Intake => current;
export const subscribeIntake = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};
export const useShareIntake = (): Intake => useSyncExternalStore(subscribeIntake, getIntake);

/**
 * Look for `#t=` in the address bar. The fragment is removed from the address bar at once (it stays in memory
 * only until the user decides) and never leaves the browser: fragments are not sent in HTTP requests.
 */
export function checkShareHash(): void {
  // the decoder is a separate chunk, only fetched for a shared link; the fragment itself is taken (and removed) at once
  const hash = location.hash;
  if (!hash.startsWith('#t=') || hash.length <= 3) return;
  const frag = hash.slice(3);
  history.replaceState(null, '', `${location.pathname}${location.search}#/import`);
  const mine = ++seq;
  set({ status: 'decoding' });
  useStore.setState({ step: 'import' });
  void import('../lib/shareLink').then(
    ({ decodeShare }) => run(decodeShare, frag, mine),
    () => mine === seq && set({ status: 'error', message: 'The link could not be read.' }),
  );
}

function run(decodeShare: (f: string) => Promise<ParsedTrip>, frag: string, mine: number): void {
  decodeShare(frag).then(
    (trip) => mine === seq && set({ status: 'ready', trip, summary: tripSummary(trip) }),
    (e: unknown) =>
      mine === seq &&
      set({
        status: 'error',
        message: e instanceof TripFileError ? e.message : 'The link could not be read.',
      }),
  );
}

/** "Open trip". */
export function acceptIntake(): void {
  if (current?.status !== 'ready') return;
  const { trip } = current;
  set(null);
  useStore.getState().loadTrip(trip);
}

/** "Ignore". */
export function dismissIntake(): void {
  seq++;
  set(null);
}
