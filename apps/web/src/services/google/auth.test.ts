import { describe, expect, it, vi } from 'vitest';
import { GoogleSignIn, GOOGLE_SCOPE, type GisApi, type TokenResponse } from './auth';

/** A fake Google Identity Services: each requestAccessToken is answered by the next scripted behaviour. */
function fakeGis(script: Array<'ok' | 'closed' | 'blocked' | 'denied'>, expires: number | string = 3600) {
  const log = { init: [] as Array<{ client_id: string; scope: string }>, prompts: [] as Array<string | undefined>, revoked: [] as string[] };
  let n = 0;
  const gis: GisApi = {
    accounts: {
      oauth2: {
        initTokenClient: (cfg) => {
          log.init.push({ client_id: cfg.client_id, scope: cfg.scope });
          return {
            requestAccessToken: (o) => {
              log.prompts.push(o?.prompt);
              const b = script[n++] ?? 'closed';
              queueMicrotask(() => {
                if (b === 'ok') cfg.callback({ access_token: `tok${n}`, expires_in: expires } satisfies TokenResponse);
                else if (b === 'denied') cfg.callback({ error: 'access_denied' });
                else cfg.error_callback?.({ type: b === 'blocked' ? 'popup_failed_to_open' : 'popup_closed' });
              });
            },
          };
        },
        revoke: (t, done) => {
          log.revoked.push(t);
          done?.({ successful: true });
        },
      },
    },
  };
  return { gis, log };
}

const make = (script: Parameters<typeof fakeGis>[0], now = { t: 0 }, expires?: number | string) => {
  const f = fakeGis(script, expires);
  const load = vi.fn(async () => f.gis);
  const auth = new GoogleSignIn({ clientId: 'cid.apps.googleusercontent.com', load, now: () => now.t });
  return { ...f, load, auth, now };
};

describe('Google token lifecycle', () => {
  it('loads nothing until signIn, then asks for the cloud-platform scope and keeps the token in memory', async () => {
    const t = make(['ok']);
    expect(t.load).not.toHaveBeenCalled();
    expect(await t.auth.signIn()).toBe(true);
    expect(t.load).toHaveBeenCalledTimes(1);
    expect(t.log.init).toEqual([{ client_id: 'cid.apps.googleusercontent.com', scope: GOOGLE_SCOPE }]);
    expect(t.auth.getSnapshot()).toEqual({ status: 'in', issue: null });
    expect(await t.auth.getToken()).toBe('tok1');
    expect(t.log.prompts).toEqual(['']); // no second request while the token is live
  });

  it('renews silently (prompt "") when the token has expired, with a 30 s safety margin', async () => {
    const t = make(['ok', 'ok'], { t: 0 }, '3600'); // expires_in arrives as a string
    await t.auth.signIn();
    t.now.t = 3_560_000;
    expect(await t.auth.getToken()).toBe('tok1');
    t.now.t = 3_580_000; // inside the margin
    expect(await t.auth.getToken()).toBe('tok2');
    expect(t.log.prompts).toEqual(['', '']);
    expect(t.auth.getSnapshot().status).toBe('in');
  });

  it('concurrent renewals share one request', async () => {
    const t = make(['ok', 'ok']);
    await t.auth.signIn();
    t.now.t = 4_000_000;
    const [a, b] = await Promise.all([t.auth.getToken(), t.auth.getToken()]);
    expect(a).toBe(b);
    expect(t.log.prompts).toHaveLength(2);
  });

  it('a dismissed window leaves the user signed out with a hint, and getToken answers null', async () => {
    const t = make(['closed']);
    expect(await t.auth.signIn()).toBe(false);
    expect(t.auth.getSnapshot()).toEqual({ status: 'out', issue: 'dismissed' });
    expect(await t.auth.getToken()).toBeNull();
  });

  it('a dismissed renewal ends the session (null token, issue "expired")', async () => {
    const t = make(['ok', 'closed']);
    await t.auth.signIn();
    t.now.t = 4_000_000;
    expect(await t.auth.getToken()).toBeNull();
    expect(t.auth.getSnapshot()).toEqual({ status: 'out', issue: 'expired' });
  });

  it('maps a blocked popup and a denied account', async () => {
    const b = make(['blocked']);
    await b.auth.signIn();
    expect(b.auth.getSnapshot().issue).toBe('blocked');
    const d = make(['denied']);
    await d.auth.signIn();
    expect(d.auth.getSnapshot().issue).toBe('denied');
  });

  it('a script that cannot load is reported, not thrown', async () => {
    const auth = new GoogleSignIn({ clientId: 'cid.apps.googleusercontent.com', load: () => Promise.reject(new Error('net')) });
    expect(await auth.signIn()).toBe(false);
    expect(auth.getSnapshot()).toEqual({ status: 'out', issue: 'load-failed' });
  });

  it('a client that never answers is given up after the timeout', async () => {
    vi.useFakeTimers();
    try {
      const gis: GisApi = { accounts: { oauth2: { initTokenClient: () => ({ requestAccessToken: () => undefined }), revoke: () => undefined } } };
      const auth = new GoogleSignIn({ clientId: 'cid.apps.googleusercontent.com', load: async () => gis, timeoutMs: 1000 });
      const p = auth.signIn();
      await vi.advanceTimersByTimeAsync(1500);
      expect(await p).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sign-out revokes the token and forgets it', async () => {
    const t = make(['ok']);
    await t.auth.signIn();
    await t.auth.signOut();
    expect(t.log.revoked).toEqual(['tok1']);
    expect(t.auth.getSnapshot()).toEqual({ status: 'out', issue: null });
    expect(await t.auth.getToken()).toBeNull();
  });

  it('never writes the token to web storage', async () => {
    const store = new Map<string, string>();
    const fake = { setItem: (k: string, v: string) => store.set(k, v), getItem: (k: string) => store.get(k) ?? null };
    vi.stubGlobal('sessionStorage', fake);
    vi.stubGlobal('localStorage', fake);
    try {
      const t = make(['ok']);
      await t.auth.signIn();
      expect([...store.values()].join()).not.toContain('tok1');
      expect(store.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
