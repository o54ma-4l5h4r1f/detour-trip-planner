import { expect, test } from '@playwright/test';
import { SYNTH, upload } from './helpers';

// Run with E2E_PREVIEW=1: builds with --base=/detour-trip-planner/ and serves the built site under that sub-path.
test('borders load under the GitHub Pages sub-path', async ({ page }) => {
  const borderReqs: Array<{ url: string; status: number }> = [];
  page.on('response', (r) => {
    if (r.url().includes('/borders/')) borderReqs.push({ url: new URL(r.url()).pathname, status: r.status() });
  });
  await upload(page, SYNTH);
  await page.locator('.crow').first().click();
  await expect.poll(() => borderReqs.some((r) => /\/borders\/[A-Z]{2}\.json$/.test(r.url))).toBe(true);
  await expect.poll(() => borderReqs.some((r) => r.url.endsWith('/borders/world.json'))).toBe(true);
  expect(borderReqs.every((r) => r.url.startsWith('/detour-trip-planner/borders/') && r.status === 200)).toBe(true);
  await expect.poll(() => page.locator('.leaflet-overlay-pane path.leaflet-interactive').count()).toBeGreaterThan(0);
  console.log('BORDER REQUESTS', JSON.stringify(borderReqs));
});
