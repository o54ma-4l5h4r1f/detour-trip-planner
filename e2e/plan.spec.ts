import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { FIXTURE, QUIET } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });
const HAVE_FIXTURE = fs.existsSync(FIXTURE);

const days = (page: Page) => page.getByTestId('plan-day');
const clean = (s: string): string => s.replace(/^★\s*/, '').trim();

async function openPlan(page: Page): Promise<void> {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles(FIXTURE);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.crow')).toHaveCount(8);
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await expect(page.locator('.crow.on')).toHaveCount(1);
  await page.locator('.steps button', { hasText: 'Trip setup' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
  await page.locator('.steps button', { hasText: 'Plan' }).click();
  await expect(days(page).first()).toBeVisible();
}

/** Place names per day card (overview). */
async function order(page: Page): Promise<string[][]> {
  return days(page).evaluateAll((els) =>
    els.map((d) => [...d.querySelectorAll('.sr')].map((r) => (r.querySelector(':scope > span')?.textContent ?? '').replace(/^★\s*/, '').trim())),
  );
}
async function leftoverNames(page: Page): Promise<string[]> {
  return page.getByTestId('leftover').locator('.sr > span:first-of-type').allInnerTexts().then((a) => a.map(clean));
}
const stopNames = (page: Page) => page.getByTestId('stop').locator('.pn').allInnerTexts();
const toMin = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const arrivals = async (page: Page): Promise<number[]> => {
  const t = await page.locator('.tl.gap:has([data-testid=stop]) > .t').allInnerTexts();
  return t.map((x) => toMin(x));
};

test.describe('plan screen', () => {
  test.skip(!HAVE_FIXTURE, 'fixtures/Saved Places.json is not available');
  test.setTimeout(240_000);

  test('overview, day detail, keyboard moves, dnd, leftover, reload, screenshots', async ({ page }) => {
    await openPlan(page);
    // weather is live data: shown when it arrives, nothing otherwise
    await page.getByTestId('wx').first().waitFor({ timeout: 8000 }).catch(() => undefined);
    await page.waitForTimeout(1500);

    // ── overview
    const n = await days(page).count();
    expect(n).toBeGreaterThanOrEqual(2);
    await expect(page.locator('.tabs .tab')).toHaveCount(n + 2);
    await expect(page.locator('#panel h1')).toContainText(/days? in /);
    const first = await days(page).first().getByTestId('times').innerText();
    expect(first).toMatch(/\d\d:\d\d\s+\d\d:\d\d/);
    await expect(page.getByTestId('leftover')).toContainText('Didn’t fit');
    await expect(page.locator('.stats')).toContainText('km on foot');
    await page.screenshot({ path: `${SHOTS}/plan-overview-light-1440.png` });
    await page.evaluate(() => (document.body.dataset.theme = 'dark'));
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/plan-overview-dark-1440.png` });
    await page.evaluate(() => (document.body.dataset.theme = 'light'));
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/plan-overview-light-900.png` });
    await page.setViewportSize({ width: 1440, height: 900 });

    // ── day detail: + on a stop shifts later stops by 15 min
    const busy = (await order(page)).findIndex((d) => d.length >= 2);
    expect(busy).toBeGreaterThanOrEqual(0);
    await page.locator('.tabs .tab', { hasText: `Day ${busy + 1}` }).click();
    await expect(page.getByTestId('stop').first()).toBeVisible();
    await expect(page.getByTestId('leave')).toHaveText(/\d\d:\d\d/);
    await page.screenshot({ path: `${SHOTS}/plan-day-light-1440.png` });
    const t0 = await arrivals(page);
    await page.getByTestId('stop').first().getByRole('button', { name: /Extend the stay/ }).click();
    await expect.poll(async () => (await arrivals(page))[1]).toBe(t0[1]! + 15);
    await page.getByTestId('stop').first().getByRole('button', { name: /Shorten the stay/ }).click();
    await expect.poll(async () => (await arrivals(page))[1]).toBe(t0[1]);

    // ── keyboard only: move the first stop down, then to another day with the select
    await page.locator('.tabs .tab', { hasText: 'Overview' }).click();
    const before = await order(page);
    await page.locator('.tabs .tab', { hasText: `Day ${busy + 1}` }).click();
    const names0 = await stopNames(page);
    const row = page.getByTestId('stop').first();
    await row.focus();
    await expect(row).toBeFocused();
    await page.keyboard.press('Alt+ArrowDown');
    await expect.poll(() => stopNames(page).then((a) => a[1])).toBe(names0[0]);
    await expect(page.getByTestId('plan-live')).toContainText(`Moved ${names0[0]} to position 2`);
    // focus stays in the moved row's controls
    const moved = names0[0]!;
    const sel = page.getByRole('combobox', { name: `Move ${moved} to…` });
    await sel.focus();
    await expect(sel).toBeFocused();
    const target = busy === 0 ? 1 : 0;
    await sel.selectOption({ label: `Day ${target + 1}` });
    await expect(page.getByTestId('plan-live')).toContainText(`Moved ${moved} to Day ${target + 1}`);
    await expect.poll(() => stopNames(page)).not.toContain(moved);
    await page.locator('.tabs .tab', { hasText: 'Overview' }).click();
    const after = await order(page);
    expect(after[target]).toContain(moved);
    // no re-plan: every other day keeps its order, the source day lost only that place
    after.forEach((d, i) => {
      if (i === target) expect(d.filter((x) => x !== moved)).toEqual(before[i]);
      else if (i === busy) expect(d).toEqual(before[i]!.filter((x) => x !== moved));
      else expect(d).toEqual(before[i]);
    });
    // the 1st stop moved down by one, so the former 2nd stop is now first
    expect(after[busy]![0]).toBe(names0[1]);

    // ── drag a stop onto another stop with real mouse events
    const dayOrders = await order(page);
    const dragDay = dayOrders.findIndex((d) => d.length >= 3);
    expect(dragDay).toBeGreaterThanOrEqual(0);
    await page.locator('.tabs .tab', { hasText: `Day ${dragDay + 1}` }).click();
    const names1 = await stopNames(page);
    await page.getByTestId('stop').nth(2).dragTo(page.getByTestId('stop').nth(0));
    await expect.poll(() => stopNames(page)).toEqual([names1[2]!, names1[0]!, names1[1]!, ...names1.slice(3)]);
    // ...and onto a day tab
    const other = dragDay === 0 ? 1 : 0;
    await page.getByTestId('stop').nth(0).dragTo(page.locator('.tabs .tab', { hasText: `Day ${other + 1}` }));
    await expect.poll(() => stopNames(page)).not.toContain(names1[2]!);
    await page.locator('.tabs .tab', { hasText: 'Overview' }).click();
    expect((await order(page))[other]).toContain(names1[2]!);

    // ── leftover bucket: move one place to Later (overview select), then must-see callout
    const lo0 = await leftoverNames(page);
    const victim = (await order(page))[0]![0]!;
    const vrow = days(page).nth(0).locator('.sr').first();
    await vrow.hover();
    await vrow.getByRole('combobox').selectOption({ label: 'Later' });
    await expect.poll(() => leftoverNames(page)).toEqual(expect.arrayContaining([victim]));
    expect((await leftoverNames(page)).length).toBe(lo0.length + 1);
    await expect(page.getByTestId('plan-live')).toContainText(`Moved ${victim} to Later`);

    // ── overfill a day until it is flagged late
    for (let i = 0; i < 12 && (await page.getByTestId('late-tag').count()) === 0; i++) {
      const o = await order(page);
      const src = o.findIndex((d, di) => di > 0 && d.length > 0);
      const r = src >= 0 ? days(page).nth(src).locator('.sr').first() : page.getByTestId('leftover').locator('.sr').first();
      await r.focus();
      await r.getByRole('combobox').selectOption({ label: 'Day 1' });
    }
    await expect(page.getByTestId('late-tag').first()).toContainText(/Back .* late/);
    await page.screenshot({ path: `${SHOTS}/plan-overview-late-1440.png` });

    // must-see that does not fit is called out
    const mustName = (await order(page))[0]![0]!;
    await days(page).nth(0).locator('.dh').click();
    await page.getByRole('button', { name: `Must-see: ${mustName}` }).first().click();
    await page.getByRole('combobox', { name: `Move ${mustName} to…` }).selectOption({ label: 'Later' });
    await page.locator('.tabs .tab', { hasText: 'Overview' }).click();
    await expect(page.getByTestId('unfit-note')).toContainText(/must-sees? didn’t fit/);
    const row2 = page.getByTestId('leftover').locator('.sr', { hasText: mustName });
    await expect(row2.locator('.tag.x')).toHaveText('Must-see');

    // ── re-plan asks first after manual edits
    await page.getByRole('button', { name: 'Re-plan automatically' }).click();
    await expect(page.getByTestId('replan-confirm')).toContainText('Re-plan will reshuffle unlocked days');
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('replan-confirm')).toHaveCount(0);

    // ── reload: manual order survives
    const manual = await order(page);
    const manualLeft = await leftoverNames(page);
    await page.waitForTimeout(500);
    await page.reload();
    await expect(days(page).first()).toBeVisible({ timeout: 20_000 });
    expect(await order(page)).toEqual(manual);
    expect(await leftoverNames(page)).toEqual(manualLeft);

    // ── re-plan confirmed re-shuffles
    await page.getByRole('button', { name: 'Re-plan automatically' }).click();
    await page.getByRole('button', { name: 'Re-plan', exact: true }).click();
    await expect(page.getByTestId('late-tag')).toHaveCount(0);
  });

  test('map pin highlights while a row is hovered', async ({ page }) => {
    await openPlan(page);
    await page.waitForTimeout(800);
    await days(page).nth(0).locator('.sr').first().hover();
    await expect(page.locator('.leaflet-marker-icon.hot')).toHaveCount(1);
    await page.mouse.move(1200, 600);
    await expect(page.locator('.leaflet-marker-icon.hot')).toHaveCount(0);
  });

  test('prototype reference screenshots (same fixture, same country)', async ({ page }) => {
    const proto = path.resolve(process.cwd(), 'design/Trip Planner.html');
    test.skip(!fs.existsSync(proto), 'design prototype is not available');
    await page.goto(`file://${proto}`);
    await page.locator('#file').setInputFiles(FIXTURE);
    await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.locator('.day').first()).toBeVisible();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/proto-overview-light-1440.png` });
    await page.locator('.tabs .tab', { hasText: 'Day 1' }).click();
    await expect(page.locator('.tl').first()).toBeVisible();
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${SHOTS}/proto-day-light-1440.png` });
  });
});
