import { chromium, type FullConfig } from '@playwright/test';

/**
 * Warm the server before the first test: the dev server transforms every module on first request, which on a cold
 * start (or a busy machine) can eat the 20 s the first spec allows for the import card. Loading the app once and
 * waiting for the network to go quiet makes the start deterministic. The preview server is static, so it is a no-op there.
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) return;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // everything third-party is refused: only the app's own files are being warmed
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
    for (let i = 0; i < 2; i++) {
      await page.goto(`${baseURL}?enrich=off`, { waitUntil: 'networkidle', timeout: 120_000 });
      await page.locator('#file').waitFor({ state: 'attached', timeout: 120_000 });
    }
  } finally {
    await browser.close();
  }
}
