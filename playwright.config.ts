import { defineConfig, devices } from '@playwright/test';

/** E2E_PREVIEW=1 builds with the GitHub Pages sub-path and tests the built site; otherwise the dev server. */
const preview = process.env.E2E_PREVIEW === '1';
const BASE = '/detour-trip-planner/';
const port = preview ? 4173 : 5173;

/** Fake public identifiers: the Google feature is "configured" for the specs (nothing real is ever contacted). */
const GOOGLE_ENV = { VITE_GOOGLE_CLIENT_ID: 'test-client-123456.apps.googleusercontent.com', VITE_GOOGLE_PROJECT_ID: 'test-project-123' };
const NO_GOOGLE_ENV = { VITE_GOOGLE_CLIENT_ID: '', VITE_GOOGLE_PROJECT_ID: '' };
const OFF_PORT = 5174; // dev: feature unconfigured
const GCSP_PORT = 4175; // preview: build WITH the feature configured (CSP check)
const url = (port: number): string => `http://127.0.0.1:${port}${preview ? BASE : '/'}`;
const mockedEnv = preview || process.env.E2E_REAL ? {} : { VITE_NOMINATIM_MAX_REQUESTS: '8' };

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  retries: 0,
  globalSetup: './e2e/global-setup.ts',
  reporter: [['list']],
  use: {
    baseURL: url(port),
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
  },
  projects: preview
    ? [
        { name: 'app', testMatch: /(basepath|xss|privacy|bundle)\.spec\.ts/ },
        { name: 'google-csp', testMatch: /googlecsp\.spec\.ts/, use: { baseURL: url(GCSP_PORT) } },
      ]
    : [
        { name: 'app', testMatch: /(xss|privacy|explore|setup|plan|board|boardphoto|discover|enrich|share|robust|design|google|export|undo|phone)\.spec\.ts/ },
        { name: 'google-off', testMatch: /googleoff\.spec\.ts/, use: { baseURL: url(OFF_PORT) } },
      ],
  webServer: preview
    ? [
        {
          command: `npm run build -w @detour/web -- --base=${BASE} && npm run preview -w @detour/web -- --base=${BASE} --port ${port} --strictPort --host 127.0.0.1`,
          url: url(port),
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
        },
        {
          command: `npm run build -w @detour/web -- --base=${BASE} --outDir dist-google && npm run preview -w @detour/web -- --base=${BASE} --outDir dist-google --port ${GCSP_PORT} --strictPort --host 127.0.0.1 --bypass-lock`,
          url: url(GCSP_PORT),
          env: GOOGLE_ENV,
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
        },
      ]
    : [
        {
          command: 'npm run dev -w @detour/web -- --host 127.0.0.1 --strictPort',
          url: url(port),
          // mocked specs: a Discover query asks Nominatim 8 times, not 20 (about 9 s instead of 22 s); real-network runs keep the full budget
          env: { ...mockedEnv, ...GOOGLE_ENV },
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
        },
        {
          command: `npm run dev -w @detour/web -- --host 127.0.0.1 --port ${OFF_PORT} --strictPort --bypass-lock`,
          url: url(OFF_PORT),
          env: { ...mockedEnv, ...NO_GOOGLE_ENV },
          reuseExistingServer: !process.env.CI,
          timeout: 180_000,
        },
      ],
});
