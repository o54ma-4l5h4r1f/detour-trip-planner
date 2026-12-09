/**
 * The Google ratings runtime of this tab: sign-in state, the Places provider, the request budget, plain-language
 * problems, the first-use confirmation and the in-memory Google content of saved places (photo names, attributions).
 * Everything here is memory only. Nothing of it reaches sessionStorage, trip files or share links (Google Maps
 * Platform terms: no storing or redistributing Google content), and a reload means signing in again.
 */
import { useSyncExternalStore } from 'react';
import {
  CompositePlacesProvider,
  DEFAULT_SESSION_BUDGET,
  GooglePlacesProvider,
  GoogleRatingsOverlay,
  ProviderError,
  type PlaceDetails,
  type PlaceRef,
  type PlacesProvider,
} from './providers';
import { GoogleSignIn, type AuthSnapshot } from './auth';
import { googleConfig, type GoogleConfig } from './config';

export const SESSION_BUDGET = DEFAULT_SESSION_BUDGET;

/** What went wrong, in terms of what the owner can do about it. */
export type GoogleProblem = 'not-signed-in' | 'not-tester' | 'api-disabled' | 'billing' | 'budget' | 'session-cap' | 'forbidden' | 'unreachable';

export const PROBLEM_TEXT: Record<GoogleProblem, string> = {
  'not-signed-in': 'Your Google sign-in ended. Sign in again to keep the ratings.',
  'not-tester': 'Google did not accept this account. Add it as a test user on the OAuth consent screen of your Google Cloud project, then sign in again.',
  'api-disabled': 'Places API (New) is not enabled in your Google Cloud project. Enable it in the API library, then try again.',
  billing: 'Billing is not enabled for your Google Cloud project. Turn it on, then try again.',
  budget: 'Google says the quota or budget of your project is used up. Raise it in the Cloud console, or try again later.',
  'session-cap': `The cap of ${SESSION_BUDGET} Google requests for this session is reached. Ratings already loaded stay; reload and sign in again for more.`,
  forbidden: 'Google refused the request. Check that Places API (New) and billing are on for your project and that you are a test user.',
  unreachable: 'Google could not be reached. The usual map data is still used.',
};

/** ProviderError (google.ts codes) -> the fix to show. Never exposes Google's raw message. */
export function problemOf(e: unknown): GoogleProblem {
  if (!(e instanceof ProviderError)) return 'unreachable';
  switch (e.code) {
    case 'google_auth':
      return 'not-signed-in';
    case 'session_budget':
      return 'session-cap';
    case 'quota_exhausted':
      return 'budget';
    case 'google_forbidden':
      if (/billing/i.test(e.message)) return 'billing';
      if (/has not been used|not enabled|disabled|SERVICE_DISABLED/i.test(e.message)) return 'api-disabled';
      if (/test user|access_denied|not allowed|verif/i.test(e.message)) return 'not-tester';
      return 'forbidden';
    default:
      return 'unreachable';
  }
}

export type ConsentKind = 'search' | 'saved';
export interface ConfirmRequest {
  kind: ConsentKind;
  n: number;
}

/** The slice of Google content kept in memory for a saved place. */
export interface GoogleExtra {
  photos: string[];
  attributions: { name: string; uri?: string }[][];
}

export interface GoogleSnapshot {
  configured: boolean;
  auth: AuthSnapshot;
  signedIn: boolean;
  used: number;
  limit: number;
  problem: GoogleProblem | null;
  consent: Record<ConsentKind, boolean>;
  /** Saved-place lookups were declined with "Not now" (the menu offers them again). */
  savedDeclined: boolean;
  confirm: ConfirmRequest | null;
  /** Bumped when Google data appeared or went away (sign-in, sign-out, consent): views re-read the provider. */
  epoch: number;
}

/** Provider that reports what it sees (problems, request count) to the session. */
class ObservedGoogle extends GooglePlacesProvider {
  constructor(opts: ConstructorParameters<typeof GooglePlacesProvider>[0], private seen: { ok(): void; fail(e: unknown): void }) {
    super(opts);
  }
  private async watch<T>(run: () => Promise<T>): Promise<T> {
    try {
      const r = await run();
      this.seen.ok();
      return r;
    } catch (e) {
      this.seen.fail(e);
      throw e;
    }
  }
  override nearby(q: Parameters<GooglePlacesProvider['nearby']>[0]) {
    return this.watch(() => super.nearby(q));
  }
  override details(ref: PlaceRef) {
    return this.watch(() => super.details(ref));
  }
  override detailsBatch(refs: readonly PlaceRef[], opts?: Parameters<GooglePlacesProvider['detailsBatch']>[1]) {
    return this.watch(() => super.detailsBatch(refs, opts));
  }
  override resolvePhoto(name: string, w: number) {
    return this.watch(() => super.resolvePhoto(name, w));
  }
}

export class GoogleSession {
  private subs = new Set<() => void>();
  private auth: GoogleSignIn | null = null;
  private provider: ObservedGoogle | null = null;
  private spent = 0; // requests of providers dropped at sign-out: the session cap stays honest
  private overlay: { base: CompositePlacesProvider; g: ObservedGoogle; o: GoogleRatingsOverlay } | null = null;
  private extras = new Map<string, GoogleExtra>();
  private problem: GoogleProblem | null = null;
  private consent: Record<ConsentKind, boolean> = { search: false, saved: false };
  private savedDeclined = false;
  private confirm: (ConfirmRequest & { done: Promise<boolean>; resolve: (v: boolean) => void }) | null = null;
  private epoch = 0;
  private snap: GoogleSnapshot;
  private authOff: (() => void) | null = null;

  constructor(
    private makeAuth: (c: GoogleConfig) => GoogleSignIn = (c) => new GoogleSignIn({ clientId: c.clientId }),
    private config: () => GoogleConfig | null = googleConfig,
  ) {
    this.snap = this.build();
  }

  private get used(): number {
    return this.spent + (this.provider?.requestsUsed ?? 0);
  }

  private build(): GoogleSnapshot {
    const auth = this.auth?.getSnapshot() ?? { status: 'out' as const, issue: null };
    return {
      configured: this.config() !== null,
      auth,
      signedIn: auth.status === 'in',
      used: this.used,
      limit: SESSION_BUDGET,
      problem: this.problem,
      consent: { ...this.consent },
      savedDeclined: this.savedDeclined,
      confirm: this.confirm ? { kind: this.confirm.kind, n: this.confirm.n } : null,
      epoch: this.epoch,
    };
  }
  private notify(bump = false): void {
    if (bump) this.epoch++;
    this.snap = this.build();
    for (const f of [...this.subs]) f();
  }
  getSnapshot = (): GoogleSnapshot => this.snap;
  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };

  get signedIn(): boolean {
    return this.snap.signedIn;
  }

  /** The signed-in Places provider (null when signed out). */
  google(): GooglePlacesProvider | null {
    return this.signedIn ? this.provider : null;
  }

  private makeProvider(): ObservedGoogle | null {
    const c = this.config();
    const auth = this.auth;
    if (!c || !auth) return null;
    return new ObservedGoogle(
      { auth: { kind: 'oauth', getToken: () => auth.getToken(), projectId: c.projectId }, budget: Math.max(0, SESSION_BUDGET - this.spent) },
      {
        ok: () => this.notify(),
        fail: (e) => {
          const p = problemOf(e);
          const changed = p !== this.problem;
          this.problem = p;
          this.notify(changed);
        },
      },
    );
  }

  /** "Sign in with Google" click. Loads the Google script now (never before). */
  async signIn(): Promise<boolean> {
    const c = this.config();
    if (!c) return false;
    this.auth ??= this.makeAuth(c);
    if (!this.authOff) this.authOff = this.auth.subscribe(() => this.notify());
    this.problem = null;
    const ok = await this.auth.signIn();
    if (ok) {
      this.provider ??= this.makeProvider();
      this.notify(true);
    }
    return ok;
  }

  async signOut(): Promise<void> {
    if (this.provider) this.spent += this.provider.requestsUsed;
    this.provider = null;
    this.overlay = null;
    this.extras.clear();
    this.consent = { search: false, saved: false };
    this.savedDeclined = false;
    this.problem = null;
    this.resolveConfirm(false);
    await this.auth?.signOut();
    this.notify(true);
  }

  /** The owner fixed something in the Cloud console: use Google again. */
  retry(): void {
    this.problem = null;
    this.overlay = null;
    this.notify(true);
  }

  /** The places provider for searches: the keyless composite with Google over it once signed in and allowed. */
  searchProvider(base: PlacesProvider): PlacesProvider {
    const g = this.google();
    if (!g || !this.consent.search || !(base instanceof CompositePlacesProvider)) return base;
    if (!this.overlay || this.overlay.base !== base || this.overlay.g !== this.provider) {
      this.overlay = { base, g: this.provider as ObservedGoogle, o: new GoogleRatingsOverlay(base, g) };
    }
    return this.overlay.o;
  }

  // ───────── first-use confirmation ─────────

  private resolveConfirm(v: boolean): void {
    const c = this.confirm;
    this.confirm = null;
    c?.resolve(v);
  }

  /** True when Google may be asked now; shows the small confirm card the first time. */
  ask(kind: ConsentKind, n: number): Promise<boolean> {
    if (!this.signedIn) return Promise.resolve(false);
    if (this.consent[kind]) return Promise.resolve(true);
    if (this.confirm) return this.confirm.done;
    let resolve!: (v: boolean) => void;
    const done = new Promise<boolean>((r) => (resolve = r));
    this.confirm = { kind, n, done, resolve };
    this.notify();
    return done;
  }

  answer(yes: boolean, dontAsk: boolean): void {
    const c = this.confirm;
    if (!c) return;
    if (yes) {
      this.consent[c.kind] = true;
      if (dontAsk) this.consent = { search: true, saved: true };
      if (this.consent.saved) this.savedDeclined = false;
    } else if (c.kind === 'saved') this.savedDeclined = true;
    this.resolveConfirm(yes);
    this.notify(yes);
  }

  /** Menu: "Look up saved places" after a "Not now". */
  allowSaved(): void {
    this.savedDeclined = false;
    this.notify(true);
  }

  // ───────── memory of Google content per saved place ─────────

  remember(id: string, d: Pick<PlaceDetails, 'photos' | 'photoAttributions'>): void {
    if (d.photos.length > 0) this.extras.set(id, { photos: [...d.photos], attributions: d.photoAttributions ?? [] });
  }
  extra(id: string): GoogleExtra | undefined {
    return this.extras.get(id);
  }
}

let shared: GoogleSession | null = null;
export const googleSession = (): GoogleSession => (shared ??= new GoogleSession());
/** Tests. */
export const setGoogleSession = (s: GoogleSession | null): void => {
  shared = s;
};

export function useGoogle(): GoogleSnapshot {
  const s = googleSession();
  return useSyncExternalStore(s.subscribe, s.getSnapshot);
}
