import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { SYNTH } from './helpers';
import { mockGoogle, quietWorld } from './googleMock';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

const menu = (p: Page) => p.getByRole('button', { name: /^Trip ▾/ });
const openMenu = async (p: Page) => {
  await menu(p).click();
  await expect(p.locator('.tmenu')).toBeVisible();
};
const rows = (p: Page) => p.locator('#dres .rc:not(.sk)');

async function start(page: Page, opts: Parameters<typeof mockGoogle>[1] = {}) {
  const g = await mockGoogle(page, opts);
  await quietWorld(page);
  await page.goto('./');
  await page.locator('#file').setInputFiles(SYNTH);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  // lookups on (the saved-place gate still applies to Google)
  await page.getByTestId('lookups-notice').getByRole('button', { name: 'OK' }).click();
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  return g;
}
async function signIn(page: Page) {
  await openMenu(page);
  await page.getByTestId('google-signin').click();
  await expect(page.getByTestId('google-status')).toContainText('Ratings on · 0 of 300 requests used this session');
  await page.keyboard.press('Escape');
}
const toDiscover = async (page: Page) => {
  await page.locator('.steps button', { hasText: 'Discover' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Find more to add');
};

test('configured but signed out: the menu offers sign-in and nothing is requested', async ({ page }) => {
  const g = await start(page);
  await openMenu(page);
  await expect(page.getByTestId('google-section')).toContainText('Adds star ratings, prices and opening hours from Google Maps');
  await expect(page.getByRole('link', { name: 'How it works' })).toHaveAttribute('href', /#google-ratings-optional$/);
  await page.screenshot({ path: `${SHOTS}/google-menu-signedout.png` });
  expect(g.requests).toHaveLength(0);
});

test('sign in -> Discover ratings and price -> sheet attribution -> saved ratings -> sign out', async ({ page }) => {
  const g = await start(page);
  await signIn(page);
  expect(g.gsiLoads()).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __gsiCfg: { scope: string } }).__gsiCfg.scope)).toBe('https://www.googleapis.com/auth/cloud-platform');

  // saved places: the first Google lookup is confirmed once, then ratings appear in the list
  await expect(page.getByTestId('google-confirm')).toContainText(/Look up \d+ places on Google\? About \d+ requests/);
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByTestId('place-rating').first()).toBeVisible();
  await expect(page.getByTestId('place-rating').filter({ hasText: '4.8 ★' })).toHaveCount(1);
  const calls = g.requests.filter((r) => r.method === 'POST');
  expect(calls[0]!.auth).toBe('Bearer ya29.stub-token-1');
  expect(calls[0]!.project).toBe('test-project-123');

  await toDiscover(page);
  await expect(page.getByTestId('google-confirm')).toContainText(/Look up places on Google\? About 3 requests/);
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByText('Rating at least')).toBeVisible();
  await page.getByRole('button', { name: /More filters/ }).click();
  await expect(page.getByText('Number of ratings')).toBeVisible();
  await page.getByRole('slider', { name: 'Rating at least' }).evaluate((el) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, '3');
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect(rows(page).first()).toBeVisible({ timeout: 20_000 });
  const cafe = rows(page).filter({ has: page.locator('.pn', { hasText: 'Harbor Test Cafe' }) });
  await expect(cafe.locator('.ps').first()).toContainText('4.6 ★ (2,310) · Café · $$');
  await expect(page.getByRole('button', { name: 'Price' }).or(page.locator('.chip', { hasText: '$$' })).first()).toBeVisible();
  await expect(page.locator('.leaflet-marker-icon[title="Harbor Test Cafe"]')).toContainText('4.6');
  await expect(page.getByRole('radio', { name: 'Most rated' }).or(page.getByRole('button', { name: 'Most rated' })).first()).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/google-discover.png` });

  await cafe.locator('.pn').click();
  await expect(page.getByTestId('sheet-meta')).toContainText('4.6 ★ (2,310 ratings)');
  await expect(page.getByTestId('sheet-meta')).toContainText('Google');
  await expect(page.getByTestId('google-photo-credit')).toContainText('Jane Photographer');
  await expect(page.getByTestId('sheet-hero')).toHaveAttribute('data-photo', 'yes');
  await page.screenshot({ path: `${SHOTS}/google-sheet.png` });

  // nothing Google gave is in storage
  const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }));
  expect(stored).not.toMatch(/ya29|4\.6|Jane Photographer|ChIJ|userRatingCount|googleusercontent/);

  // sign out: popularity UI is back, the token was revoked, no further Google requests
  await openMenu(page);
  await page.getByTestId('google-signout').click();
  expect(await page.evaluate(() => (window as unknown as { __revoked: string[] }).__revoked)).toEqual(['ya29.stub-token-1']);
  await expect(page.getByText('Popularity at least')).toBeVisible();
  await expect(page.getByTestId('place-rating')).toHaveCount(0);
  const n = g.requests.length;
  await page.keyboard.press('Escape');
  await page.locator('.steps button', { hasText: 'Explore' }).click();
  await toDiscover(page);
  await page.waitForTimeout(800);
  expect(g.requests.length).toBe(n);
});

test('"Not now" keeps the usual sources and sends nothing to Google', async ({ page }) => {
  const g = await start(page);
  await signIn(page);
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Not now' }).click();
  await toDiscover(page);
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByText('Popularity at least')).toBeVisible();
  expect(g.placesCalls()).toBe(0);
});

test('403 (API not enabled) is explained, never raw JSON', async ({ page }) => {
  await start(page, { fail: { status: 403, code: 'PERMISSION_DENIED', message: 'Places API (New) has not been used in project 123 before or it is disabled.' } });
  await signIn(page);
  await page.getByTestId('google-confirm').getByRole('button', { name: 'Look up' }).click();
  await openMenu(page);
  await expect(page.getByTestId('google-error')).toContainText('Places API (New) is not enabled in your Google Cloud project');
  await expect(page.getByTestId('google-error')).not.toContainText('PERMISSION_DENIED');
  await expect(page.getByTestId('google-status')).toContainText('Ratings paused');
});

test('closing the Google window leaves the app signed out with a hint', async ({ page }) => {
  await start(page);
  await openMenu(page);
  await page.addInitScript(() => undefined);
  await page.route('https://accounts.google.com/gsi/client', (r) =>
    r.fulfill({ status: 200, contentType: 'text/javascript', body: "window.google={accounts:{oauth2:{initTokenClient:function(c){return{requestAccessToken:function(){c.error_callback({type:'popup_closed'})}}},revoke:function(){}}}};" }),
  );
  await page.getByTestId('google-signin').click();
  await expect(page.getByTestId('google-error')).toContainText('The Google window was closed');
  await expect(page.getByTestId('google-signin')).toBeVisible();
});

test('keyboard: the sign-in button is reachable inside the Trip menu', async ({ page }) => {
  await start(page);
  await menu(page).focus();
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  await expect(page.getByTestId('google-signin')).toBeFocused();
});
