import { expect, test } from '@playwright/test';
import { SYNTH } from './helpers';
import { mockGoogle, quietWorld } from './googleMock';
import { cspViolations, watchPage } from './security';

// preview build WITH the feature configured: the Google script, the sign-in and the Places calls obey the real CSP
test('configured build: sign in and a Discover search raise zero CSP violations', async ({ page }) => {
  const seen = await watchPage(page);
  const g = await mockGoogle(page);
  await quietWorld(page);
  await page.goto('./');
  expect(g.requests).toHaveLength(0);
  await page.locator('#file').setInputFiles(SYNTH);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await page.getByRole('button', { name: /^Trip ▾/ }).click();
  await page.getByTestId('google-signin').click();
  await expect(page.getByTestId('google-status')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Look up' }).click();
  await page.locator('.steps button', { hasText: 'Discover' }).click();
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Look up' }).click();
  await expect(page.locator('#dres .rc:not(.sk)').first()).toBeVisible({ timeout: 30_000 });
  expect(g.gsiLoads()).toBe(1);
  expect(await cspViolations(page, seen)).toEqual([]);
});
