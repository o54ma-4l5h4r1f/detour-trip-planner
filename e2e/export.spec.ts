import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import { openSynthPlan } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

const openMenu = async (p: Page) => {
  await p.getByRole('button', { name: /^Trip ▾/ }).click();
  await expect(p.locator('.tmenu')).toBeVisible();
};
const item = (p: Page, name: string) => p.getByRole('menuitem', { name });
const status = (p: Page) => p.locator('.tmenu-wrap [role=status]');

test.describe('take the plan with you', () => {
  test('Google Maps links: overview, day detail, board, per-leg Navigate', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    const overview = page.getByTestId('plan-day').first().getByRole('link', { name: /Open day in Google Maps/ });
    await expect(overview).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&origin=[\d.%C-]+&destination=/);
    await expect(overview).toHaveAttribute('target', '_blank');
    await expect(overview).toHaveAttribute('rel', 'noopener noreferrer');
    const href = (await overview.getAttribute('href'))!;
    const sp = new URL(href).searchParams;
    expect(sp.get('origin')).toMatch(/^[\d.]+,[\d.]+$/);
    expect(['driving', 'walking']).toContain(sp.get('travelmode'));

    await page.getByTestId('plan-day').first().getByRole('button', { name: /^Open Day 1/ }).click();
    await expect(page.locator('section[aria-label="Day 1"]').getByRole('link', { name: /Open day in Google Maps/ })).toHaveAttribute('href', href);
    const nav = page.locator('section[aria-label="Day 1"] a.navi').first();
    await expect(nav).toHaveAttribute('href', /maps\/dir\/\?api=1&origin=.*travelmode=(walking|driving)$/);
    await expect(nav).toHaveAttribute('aria-label', /^Navigate: (walk|drive) to /);
    await nav.focus();
    await expect(nav).toBeFocused();

    await page.getByRole('button', { name: '← All days' }).click();
    await page.getByRole('button', { name: 'open the planning board' }).click();
    await expect(page.getByTestId('board-col').first().getByRole('link', { name: /Open day in Google Maps/ })).toHaveAttribute('href', href);
  });

  test('menu items, keyboard, announcements, screenshots light and dark', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    await openMenu(page);
    for (const n of ['Print / save as PDF', 'Add to calendar (.ics)', 'Copy itinerary as text']) await expect(item(page, n)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/trip-menu-light.png` });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /Dark mode|Light mode/ }).click();
    await openMenu(page);
    await page.screenshot({ path: `${SHOTS}/trip-menu-dark.png` });
    // keyboard only: arrow to "Add to calendar", Enter
    await page.keyboard.press('Home');
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown');
    await expect(item(page, 'Add to calendar (.ics)')).toBeFocused();
    const dl = page.waitForEvent('download');
    await page.keyboard.press('Enter');
    const d = await dl;
    expect(d.suggestedFilename()).toMatch(/^detour-[a-z-]+-\d{4}-\d{2}-\d{2}\.ics$/);
    await expect(status(page)).toContainText('Calendar file saved');
  });

  test('calendar file is RFC 5545-shaped', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    await openMenu(page);
    const dl = page.waitForEvent('download');
    await item(page, 'Add to calendar (.ics)').click();
    const path = await (await dl).path();
    const ics = fs.readFileSync(path, 'utf8');
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/);
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBeGreaterThan(14);
    expect(ics).toMatch(/DTSTART:\d{8}T\d{6}\r\n/);
    expect(ics).toContain('SUMMARY:Detour — Day 1');
    expect(ics).toMatch(/GEO:41\.\d+;28\.\d+/);
    for (const l of ics.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
  });

  test('copy as text', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openSynthPlan(page, 14, 'plan');
    await openMenu(page);
    await item(page, 'Copy itinerary as text').click();
    await expect(status(page)).toContainText('Itinerary copied as text');
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toContain('Day 1 ·');
    expect(text).toContain('Testplace');
    expect(text).toContain('Map: https://www.google.com/maps/dir/');
  });

  test('print layout: print-only DOM, black on white, no map, PDF smoke', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    await page.evaluate(() => {
      (window as unknown as { __prints: number }).__prints = 0;
      window.print = () => void ((window as unknown as { __prints: number }).__prints++);
    });
    await expect(page.getByTestId('print-doc')).toHaveCount(0); // nothing in the DOM until printing
    await page.getByTestId('print-plan').click();
    await expect(page.getByTestId('print-doc')).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);
    await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
    const doc = page.getByTestId('print-doc');
    await expect(doc).toBeVisible();
    await expect(page.locator('#map')).toBeHidden();
    await expect(page.locator('#top')).toBeHidden();
    const css = await doc.evaluate((el) => ({ c: getComputedStyle(el).color, b: getComputedStyle(document.body).backgroundColor }));
    expect(css).toEqual({ c: 'rgb(0, 0, 0)', b: 'rgb(255, 255, 255)' });
    await expect(doc.locator('h1')).toContainText('trip');
    await expect(page.getByTestId('print-day').first().locator('h2')).toContainText('Day 1');
    await expect(page.getByTestId('print-day').first().locator('.pd-stop').first()).toContainText('Testplace');
    await expect(page.getByTestId('print-day').first().locator('.pd-leg').first()).toContainText(/(Walk|Drive) \d+/);
    await expect(page.getByTestId('print-day').first().getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', /maps\/dir/);
    await expect(doc.locator('.pd-foot')).toContainText('OpenStreetMap');
    await page.screenshot({ path: `${SHOTS}/print-page1.png`, fullPage: false });
    await page.setViewportSize({ width: 794, height: 1123 }); // A4 at 96 dpi: how page 1 lays out
    await page.screenshot({ path: `${SHOTS}/print-a4-page1.png` });
    const pdf = await page.pdf({ format: 'A4', printBackground: true, path: `${SHOTS}/itinerary.pdf` });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.length).toBeGreaterThan(5_000);
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(page.getByTestId('print-doc')).toHaveCount(0);
  });

  test('Ctrl+P (beforeprint) also gets the layout', async ({ page }) => {
    await openSynthPlan(page, 14, 'plan');
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(page.getByTestId('print-doc')).toHaveCount(1);
  });

  test('900 px: menu entries and the day links stay reachable', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 800 });
    await openSynthPlan(page, 14, 'plan');
    await openMenu(page);
    const box = await page.locator('.tmenu').boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(900);
    await item(page, 'Print / save as PDF').focus();
    await expect(item(page, 'Print / save as PDF')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('plan-day').first().getByRole('link', { name: /Open day in Google Maps/ })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/plan-900.png` });
  });
});
