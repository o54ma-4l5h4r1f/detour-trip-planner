/**
 * Google Identity Services, token model (implicit OAuth for a browser-only app).
 * https://developers.google.com/identity/oauth2/web/guides/use-token-model
 *
 * What the docs say and this file relies on:
 *  - `google.accounts.oauth2.initTokenClient({ client_id, scope, callback })`, then `requestAccessToken()`; the flow
 *    must start from a user gesture (a button click). The callback gets a TokenResponse with `access_token`.
 *  - Tokens are short-lived (the response carries `expires_in`, seconds); when one has expired the app calls
 *    `requestAccessToken()` again. There is no refresh token.
 *  - `google.accounts.oauth2.revoke(token, done)` removes the grant.
 *  - If the user closes the window the callback is not invoked: the reference also documents `error_callback`
 *    (`popup_closed`, `popup_failed_to_open`); both are handled, and a timeout covers a client that calls neither.
 * Not covered by the guide (so UNVERIFIED without a real client id): `prompt: ''` for a silent renewal, and whether a
 * renewal outside a user gesture is allowed to open its popup. A failed renewal simply makes getToken() return null.
 *
 * The token lives ONLY in this object's memory: never in sessionStorage/localStorage, never in a URL. A reload
 * means signing in again.
 */
export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
export const GSI_SRC = 'https://accounts.google.com/gsi/client';
/** A token is treated as expired this long before Google says so. */
const SKEW_MS = 30_000;

export interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}
export interface TokenClient {
  requestAccessToken(overrideConfig?: { prompt?: string }): void;
}
export interface GisApi {
  accounts: {
    oauth2: {
      initTokenClient(config: {
        client_id: string;
        scope: string;
        callback: (r: TokenResponse) => void;
        error_callback?: (e: { type?: string }) => void;
      }): TokenClient;
      revoke(token: string, done?: (r: { successful?: boolean; error?: string }) => void): void;
    };
  };
}

export type AuthStatus = 'out' | 'signing-in' | 'in';
export type AuthIssue = 'dismissed' | 'blocked' | 'denied' | 'load-failed' | 'expired';
export interface AuthSnapshot {
  status: AuthStatus;
  issue: AuthIssue | null;
}

/** Loads the GIS script with the DOM API (no inline script, no markup string). Resolves with `window.google`. */
export function loadGsi(doc: Document = document, win: { google?: GisApi } = window as unknown as { google?: GisApi }): Promise<GisApi> {
  if (win.google?.accounts?.oauth2) return Promise.resolve(win.google);
  return new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = GSI_SRC;
    s.async = true;
    s.onload = () => (win.google?.accounts?.oauth2 ? resolve(win.google) : reject(new Error('gsi')));
    s.onerror = () => reject(new Error('gsi'));
    doc.head.appendChild(s);
  });
}

export interface SignInOptions {
  clientId: string;
  load?: () => Promise<GisApi>;
  now?: () => number;
  /** How long to wait for a callback that never comes (popup left open / blocked). */
  timeoutMs?: number;
}

export class GoogleSignIn {
  private snap: AuthSnapshot = { status: 'out', issue: null };
  private subs = new Set<() => void>();
  private token: string | null = null;
  private expiresAt = 0;
  private gis: GisApi | null = null;
  private client: TokenClient | null = null;
  private pending: ((t: string | null, issue: AuthIssue | null) => void) | null = null;
  private renewing: Promise<string | null> | null = null;
  private now: () => number;

  constructor(private o: SignInOptions) {
    this.now = o.now ?? Date.now;
  }

  getSnapshot = (): AuthSnapshot => this.snap;
  subscribe = (fn: () => void): (() => void) => {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  };
  private set(status: AuthStatus, issue: AuthIssue | null): void {
    if (this.snap.status === status && this.snap.issue === issue) return;
    this.snap = { status, issue };
    for (const f of [...this.subs]) f();
  }

  private live(): boolean {
    return this.token !== null && this.now() < this.expiresAt - SKEW_MS;
  }

  private settle(t: string | null, issue: AuthIssue | null): void {
    const p = this.pending;
    this.pending = null;
    p?.(t, issue);
  }

  private async ensureClient(): Promise<TokenClient> {
    if (this.client) return this.client;
    this.gis = await (this.o.load ?? loadGsi)();
    this.client = this.gis.accounts.oauth2.initTokenClient({
      client_id: this.o.clientId,
      scope: GOOGLE_SCOPE,
      callback: (r) => {
        if (r.error || !r.access_token) {
          this.settle(null, r.error === 'access_denied' ? 'denied' : 'dismissed');
          return;
        }
        const secs = Number(r.expires_in);
        this.token = r.access_token;
        this.expiresAt = this.now() + (Number.isFinite(secs) && secs > 0 ? secs : 3600) * 1000;
        this.settle(r.access_token, null);
      },
      error_callback: (e) => this.settle(null, e.type === 'popup_failed_to_open' ? 'blocked' : 'dismissed'),
    });
    return this.client;
  }

  private request(prompt: string): Promise<string | null> {
    if (this.renewing) return this.renewing;
    const run = (async (): Promise<string | null> => {
      let client: TokenClient;
      try {
        client = await this.ensureClient();
      } catch {
        this.set('out', 'load-failed');
        return null;
      }
      return new Promise<string | null>((resolve) => {
        const timer = setTimeout(() => this.settle(null, 'dismissed'), this.o.timeoutMs ?? 120_000);
        this.pending = (t, issue) => {
          clearTimeout(timer);
          if (t) {
            this.set('in', null);
          } else {
            this.token = null;
            this.expiresAt = 0;
            this.set('out', issue ?? 'dismissed');
          }
          resolve(t);
        };
        try {
          client.requestAccessToken({ prompt });
        } catch {
          this.settle(null, 'blocked');
        }
      });
    })();
    this.renewing = run.finally(() => {
      this.renewing = null;
    });
    return this.renewing;
  }

  /** Click handler: opens Google's own sign-in / consent window. Resolves true when a token arrived. */
  async signIn(): Promise<boolean> {
    this.set('signing-in', null);
    return (await this.request('')) !== null;
  }

  /** The live token; an expired one is renewed silently (`prompt: ''`). Null when signed out or the user dismissed. */
  async getToken(): Promise<string | null> {
    if (this.live()) return this.token;
    if (this.snap.status === 'out') return null;
    const t = await this.request('');
    if (t === null) this.set('out', 'expired');
    return t;
  }

  /** Revokes the grant and forgets everything. */
  async signOut(): Promise<void> {
    const t = this.token;
    this.token = null;
    this.expiresAt = 0;
    this.settle(null, null);
    this.set('out', null);
    if (t && this.gis) {
      try {
        this.gis.accounts.oauth2.revoke(t, () => undefined);
      } catch {
        /* nothing more to do: the token is already forgotten */
      }
    }
  }
}
