import { expect, test } from '@playwright/test';
import { cspViolations, expectNoInjection, hostileNetwork, hostileTrip, P1, P2, watchPage } from './security';

// Every text field of a trip (place names, addresses, cities, regions, stay names) and of Discover results carries
// an HTML/JS payload. Visit every screen: nothing may execute, become an element, or become a javascript: link.
test.describe('injection payloads stay text', () => {
  test.setTimeout(180_000);

  test('trip file: Explore, Discover, Setup, Plan overview / day / board, Trip menu', async ({ page, context }) => {
    const seen = await watchPage(page);
    await hostileNetwork(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('./?enrich=off');
    await page.locator('#file').setInputFiles(hostileTrip());
    await expect(page.getByTestId('plan-day').first()).toBeVisible({ timeout: 20_000 }); // a trip file opens the plan
    await expectNoInjection(page);

    // Plan overview: place names are shown as text
    await expect(page.getByTestId('plan-day').first()).toContainText(P1);
    await page.getByTestId('plan-day').first().hover();
    // day detail
    await page.getByRole('button', { name: 'Day 1', exact: true }).click();
    await expect(page.getByTestId('stop').first()).toBeVisible();
    await expectNoInjection(page);
    // map: popup of a pin and the stay tooltip
    const pin = page.locator('.leaflet-marker-icon:has(.pin.num)').first();
    await pin.dispatchEvent('click');
    await expect(page.locator('.pop h3')).toContainText(/<img|"><script>/);
    await expectNoInjection(page);
    await page.locator('.leaflet-marker-icon', { hasText: /^H$|^1$/ }).last().hover({ force: true, timeout: 3000 }).catch(() => undefined);
    await expectNoInjection(page);
    // board
    await page.getByRole('button', { name: /^Board/ }).click();
    await expect(page.getByTestId('board-col').first()).toBeVisible();
    await expectNoInjection(page);

    // Trip menu
    await page.getByRole('button', { name: /^Trip/ }).click();
    await expect(page.getByRole('menu', { name: 'Trip' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expectNoInjection(page);

    // Setup
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
    await expect(page.locator('#panel')).toContainText(P2);
    await expectNoInjection(page);

    // Explore: city chips, country rows (hover), popups
    await page.locator('.steps button', { hasText: 'Explore' }).click();
    await expect(page.locator('.crow').first()).toBeVisible();
    for (const row of await page.locator('.crow').all()) await row.hover({ timeout: 3000, force: true }).catch(() => undefined);
    for (const chip of await page.locator('.chip').all()) await chip.hover({ timeout: 3000, force: true }).catch(() => undefined);
    await expectNoInjection(page);
    await page.locator('.prow').first().click({ timeout: 5000 });
    await expect(page.locator('.pop')).toBeVisible();
    await expectNoInjection(page);

    // Discover with hostile OSM objects, results and the detail sheet
    await page.locator('.steps button', { hasText: 'Discover' }).click();
    await expect(page.locator('#panel h1')).toHaveText('Find more to add');
    const add = page.getByRole('button', { name: /^Add / });
    await expect(add.first()).toBeVisible({ timeout: 30_000 });
    await expectNoInjection(page);
    await page.locator('.leaflet-marker-icon .cand').first().dispatchEvent('click', undefined, { timeout: 3000 }).catch(() => undefined);
    await page.locator('#panel [role=button]').first().click({ timeout: 5000 }).catch(() => undefined);
    await expectNoInjection(page);
    const sheet = page.locator('#sheet');
    {
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      await expect(sheet).toContainText(/<img|"><script>/);
      await expectNoInjection(page);
      // the website and Wikipedia links of the sheet never carry the payload URLs
      const hrefs = await sheet.locator('a[href]').evaluateAll((a) => a.map((x) => x.getAttribute('href') ?? ''));
      expect(hrefs.filter((h) => /^javascript:/i.test(h))).toEqual([]);
    }
    await expect(page.locator('#panel')).toContainText(/<img|"><script>/);
    await expectNoInjection(page);

    // reload: the hostile state comes back from sessionStorage and is still only text
    await page.reload();
    await expect(page.locator('.steps button.on')).toBeVisible();
    await expectNoInjection(page);

    expect(await cspViolations(page, seen)).toEqual([]);
  });

  test('share link: the intake card and the opened trip', async ({ page, context, browser }) => {
    const seen = await watchPage(page);
    await hostileNetwork(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('./?enrich=off');
    await page.locator('#file').setInputFiles(hostileTrip());
    await expect(page.getByTestId('plan-day').first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /^Trip/ }).click();
    await page.getByRole('menuitem', { name: 'Copy share link' }).click();
    const link = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    expect(link).toContain('#t=');

    const ctx2 = await browser.newContext();
    const p2 = await ctx2.newPage();
    const seen2 = await watchPage(p2);
    await hostileNetwork(p2);
    await p2.goto(link); // the link keeps ?enrich=off of the page it was copied from
    await expect(p2.getByRole('button', { name: /^Open trip/ })).toBeVisible({ timeout: 20_000 });
    await expectNoInjection(p2);
    await p2.getByRole('button', { name: /^Open trip/ }).click();
    await expect(p2.getByTestId('plan-day').first()).toBeVisible();
    await expect(p2.getByTestId('plan-day').first()).toContainText(P1);
    await expectNoInjection(p2);
    expect(await cspViolations(p2, seen2)).toEqual([]);
    expect(await cspViolations(page, seen)).toEqual([]);
    await ctx2.close();
  });
});
