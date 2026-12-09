import { expect, test } from '@playwright/test';
import { SYNTH } from './helpers';
import { quietWorld } from './googleMock';

test('feature unconfigured: no sign-in UI and no request to any google host', async ({ page }) => {
  const hosts: string[] = [];
  page.on('request', (r) => hosts.push(new URL(r.url()).host));
  await quietWorld(page);
  await page.goto('./');
  await page.locator('#file').setInputFiles(SYNTH);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await page.getByRole('button', { name: /^Trip ▾/ }).click();
  await expect(page.locator('.tmenu')).toBeVisible();
  await expect(page.getByTestId('google-section')).toHaveCount(0);
  await expect(page.locator('.tmenu')).not.toContainText('Google');
  await page.keyboard.press('Escape');
  await page.locator('.steps button', { hasText: 'Discover' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Find more to add');
  await expect(page.getByText('Popularity at least')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(hosts.filter((h) => /google|gstatic|googleapis/.test(h))).toEqual([]);
  expect(await page.evaluate(() => document.querySelectorAll('script[src*="google"]').length)).toBe(0);
});
