import { defineConfig, devices } from '@playwright/test';

/** E2E_PREVIEW=1 builds with the GitHub Pages sub-path and tests the built site; otherwise the dev server. */
const preview = process.env.E2E_PREVIEW === '1';
const BASE = '/detour-trip-planner/';
const port = preview ? 4173 : 5173;

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  retries: 0,
  globalSetup: './e2e/global-setup.ts',
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}${preview ? BASE : '/'}`,
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: preview
      ? `npm run build -w @detour/web -- --base=${BASE} && npm run preview -w @detour/web -- --base=${BASE} --port ${port} --strictPort --host 127.0.0.1`
      : 'npm run dev -w @detour/web -- --host 127.0.0.1 --strictPort',
    url: `http://127.0.0.1:${port}${preview ? BASE : '/'}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  testMatch: preview ? /(basepath|xss|privacy)\.spec\.ts/ : /(xss|privacy|explore|setup|plan|board|discover|enrich|share|robust|design)\.spec\.ts/,
});
