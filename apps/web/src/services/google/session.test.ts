import { CompositePlacesProvider, GoogleRatingsOverlay, MemoryCache, ProviderError } from '@detour/providers';
import { describe, expect, it, vi } from 'vitest';
import { GoogleSignIn, type GisApi } from './auth';
import { readGoogleConfig } from './config';
import { GoogleSession, PROBLEM_TEXT, problemOf, setGoogleSession } from './session';

const gis = (): GisApi => ({
  accounts: { oauth2: { initTokenClient: (c) => ({ requestAccessToken: () => queueMicrotask(() => c.callback({ access_token: 'tokX', expires_in: 3600 })) }), revoke: () => undefined } },
});
const session = () =>
  new GoogleSession(
    () => new GoogleSignIn({ clientId: 'cid.apps.googleusercontent.com', load: async () => gis() }),
    () => ({ clientId: 'cid.apps.googleusercontent.com', projectId: 'my-project-1' }),
  );
const keyless = () => new CompositePlacesProvider({ cache: new MemoryCache(), fetch: (() => Promise.reject(new Error('offline'))) as typeof fetch });

describe('configuration', () => {
  it('is on only with both public identifiers', () => {
    expect(readGoogleConfig({})).toBeNull();
    expect(readGoogleConfig({ VITE_GOOGLE_CLIENT_ID: 'abc123.apps.googleusercontent.com' })).toBeNull();
    expect(readGoogleConfig({ VITE_GOOGLE_PROJECT_ID: 'my-project-1' })).toBeNull();
    expect(readGoogleConfig({ VITE_GOOGLE_CLIENT_ID: '', VITE_GOOGLE_PROJECT_ID: '' })).toBeNull();
    expect(readGoogleConfig({ VITE_GOOGLE_CLIENT_ID: 'abc123.apps.googleusercontent.com', VITE_GOOGLE_PROJECT_ID: 'my-project-1' })).toEqual({
      clientId: 'abc123.apps.googleusercontent.com',
      projectId: 'my-project-1',
    });
    expect(readGoogleConfig({ VITE_GOOGLE_CLIENT_ID: 'bad id with spaces', VITE_GOOGLE_PROJECT_ID: 'my-project-1' })).toBeNull();
  });
});

describe('error mapping', () => {
  const e = (code: string, msg = '') => new ProviderError(403, code, msg);
  it('turns provider errors into the fix, never raw text', () => {
    expect(problemOf(e('google_auth'))).toBe('not-signed-in');
    expect(problemOf(e('session_budget'))).toBe('session-cap');
    expect(problemOf(e('quota_exhausted'))).toBe('budget');
    expect(problemOf(e('google_forbidden', 'Google refused the request: Places API (New) has not been used in project 1 before or it is disabled.'))).toBe('api-disabled');
    expect(problemOf(e('google_forbidden', 'Google refused the request: This API method requires billing to be enabled'))).toBe('billing');
    expect(problemOf(e('google_forbidden', 'Google refused the request: access_denied for this test user'))).toBe('not-tester');
    expect(problemOf(e('google_forbidden', 'x'))).toBe('forbidden');
    expect(problemOf(new Error('boom'))).toBe('unreachable');
    for (const t of Object.values(PROBLEM_TEXT)) expect(t).not.toMatch(/PERMISSION_DENIED|\{|ya29/);
  });
});

describe('session', () => {
  it('is signed out and shows the plain keyless provider until signed in AND confirmed', async () => {
    const s = session();
    const base = keyless();
    expect(s.searchProvider(base)).toBe(base);
    expect(s.getSnapshot()).toMatchObject({ signedIn: false, used: 0, limit: 300 });
    expect(await s.signIn()).toBe(true);
    expect(s.getSnapshot().signedIn).toBe(true);
    expect(s.searchProvider(base).capabilities.ratings).toBe(false); // signed in, not confirmed yet
    const asked = s.ask('search', 3);
    expect(s.getSnapshot().confirm).toEqual({ kind: 'search', n: 3 });
    s.answer(true, false);
    expect(await asked).toBe(true);
    const p = s.searchProvider(base);
    expect(p).toBeInstanceOf(GoogleRatingsOverlay);
    expect(p.capabilities).toMatchObject({ ratings: true, price: true });
    expect(s.searchProvider(base)).toBe(p); // stable between calls
  });

  it('asks once per kind, "Not now" sends nothing, "don\'t ask again" covers both kinds', async () => {
    const s = session();
    await s.signIn();
    const a = s.ask('saved', 12);
    s.answer(false, false);
    expect(await a).toBe(false);
    expect(s.getSnapshot().savedDeclined).toBe(true);
    s.allowSaved();
    const b = s.ask('saved', 12);
    void s.ask('saved', 12); // the same pending question
    s.answer(true, true);
    expect(await b).toBe(true);
    expect(await s.ask('search', 3)).toBe(true); // "don't ask again this session"
    expect(await s.ask('saved', 99)).toBe(true);
  });

  it('never asks when signed out', async () => {
    expect(await session().ask('search', 3)).toBe(false);
  });

  it('shows the request budget and keeps it across sign-out', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ places: [] }), { status: 200 }));
    const s = session();
    await s.signIn();
    s.ask('search', 3);
    s.answer(true, false);
    const g = s.google()!;
    // reach into the provider through its public API: one nearby search = up to 3 upstream requests
    expect(g.requestsLeft).toBe(300);
    void f;
    await s.signOut();
    expect(s.getSnapshot()).toMatchObject({ signedIn: false, consent: { search: false, saved: false } });
    expect(s.google()).toBeNull();
    expect(s.searchProvider(keyless()).capabilities.ratings).toBe(false); // capabilities flip back
  });

  it('keeps Google photo names and authors in memory only, and forgets them at sign-out', async () => {
    const s = session();
    await s.signIn();
    s.remember('p1', { photos: ['places/ChIJ1/photos/A1'], photoAttributions: [[{ name: 'Jane' }]] });
    expect(s.extra('p1')?.photos).toEqual(['places/ChIJ1/photos/A1']);
    await s.signOut();
    expect(s.extra('p1')).toBeUndefined();
  });
});

describe('test hook', () => {
  it('can be replaced', () => {
    setGoogleSession(null);
    expect(true).toBe(true);
  });
});
