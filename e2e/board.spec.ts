import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import { FIXTURE, QUIET } from './helpers';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });
const HAVE_FIXTURE = fs.existsSync(FIXTURE);

const cols = (p: Page) => p.getByTestId('board-col');
const later = (p: Page) => p.getByTestId('board-later');
const cardsOf = (c: Locator) => c.locator('.bc');
const names = async (c: Locator) => (await c.locator('.bc .pn').allInnerTexts()).map((t) => t.replace(/^★ /, '').trim());
const metas = async (c: Locator) => c.locator('.bc .ps').allInnerTexts();
const allNames = async (p: Page) => Promise.all([0, 1, 2].map((i) => names(cols(p).nth(i))));

async function openBoard(page: Page): Promise<void> {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles(FIXTURE);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.crow')).toHaveCount(8);
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await page.locator('.steps button', { hasText: 'Plan' }).click();
  await page.getByRole('button', { name: /^Board/ }).click();
  await expect(page.locator('#board')).toBeVisible();
  await expect(cols(page)).toHaveCount(3);
}

test.describe('planning board', () => {
  test.skip(!HAVE_FIXTURE, 'fixtures/Saved Places.json is not available');
  test.setTimeout(240_000);

  test('columns, header, map stays visible, screenshots, Escape closes', async ({ page }) => {
    await openBoard(page);
    await expect(later(page)).toContainText('Later / didn’t fit');
    const c0 = cols(page).nth(0);
    await expect(c0.locator('.colh .mono')).toHaveText(/\d\d:\d\d → \d\d:\d\d/);
    await expect(c0.locator('.cst')).toHaveText(/\d+ stops? · .+ walk · .+ drive · /);
    await expect(c0.locator('.bend').first()).toContainText('Leave ');
    await expect(c0.locator('.bend').last()).toContainText(/(Back at|Check in at) .+ · \d\d:\d\d/);
    await expect(c0.getByRole('button', { name: /^Lock/ })).toHaveAttribute('aria-pressed', 'false');
    // the map keeps its pins above the board and left panel is gone
    await expect(page.locator('#panel')).toHaveCount(0);
    await page.waitForTimeout(2200);
    const bb = (await page.locator('#board').boundingBox())!;
    const pins = page.locator('.leaflet-marker-icon .pin.num');
    expect(await pins.count()).toBeGreaterThan(0);
    for (const b of await Promise.all((await pins.all()).map((l) => l.boundingBox()))) {
      if (b) expect(b.y + b.height / 2).toBeLessThan(bb.y + 4);
    }
    await page.screenshot({ path: `${SHOTS}/board-light-1440.png` });
    await page.evaluate(() => (document.body.dataset.theme = 'dark'));
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/board-dark-1440.png` });
    await page.evaluate(() => (document.body.dataset.theme = 'light'));
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `${SHOTS}/board-light-900.png` });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Escape');
    await expect(page.locator('#board')).toHaveCount(0);
    await expect(page.locator('#panel')).toBeVisible();
  });

  test('drag between days and onto a card, real mouse events', async ({ page }) => {
    await openBoard(page);
    const [a0, a1, a2] = await allNames(page);
    const m0 = await metas(cols(page).nth(0));
    const m1 = await metas(cols(page).nth(1));
    // drag the first card of day 1 onto the body of day 2 (append)
    const moved = a0![0]!;
    await cardsOf(cols(page).nth(0)).first().dragTo(cols(page).nth(1).getByTestId('board-colb'), { targetPosition: { x: 150, y: 8 } });
    await expect.poll(() => names(cols(page).nth(1))).toEqual([...a1!, moved]);
    expect(await names(cols(page).nth(0))).toEqual(a0!.slice(1));
    expect(await names(cols(page).nth(2))).toEqual(a2);
    expect(await metas(cols(page).nth(0))).not.toEqual(m0.slice(1));
    expect(await metas(cols(page).nth(1))).not.toEqual([...m1]);
    await expect(page.getByTestId('board-live')).toContainText(`${moved} is now on day 2`);

    // drag the last card of day 3 onto the first card of day 2: it lands before it
    const last = a2![a2!.length - 1]!;
    await cardsOf(cols(page).nth(2)).last().dragTo(cardsOf(cols(page).nth(1)).first());
    await expect.poll(async () => (await names(cols(page).nth(1)))[0]).toBe(last);
    expect(await names(cols(page).nth(1))).toEqual([last, ...a1!, moved]);
    expect(await names(cols(page).nth(2))).toEqual(a2!.slice(0, -1));

    // onto the Later column
    await cardsOf(cols(page).nth(2)).first().dragTo(later(page).getByTestId('board-colb'));
    await expect(later(page).locator('.bc')).toContainText([a2![0]!]);
    await expect(later(page).locator('.dn')).toHaveText(String(await later(page).locator('.bc').count()));
  });

  test('keyboard only: up/down, Move to… Later, focus follows the card', async ({ page }) => {
    await openBoard(page);
    const c0 = cols(page).nth(0);
    const before = await names(c0);
    expect(before.length).toBeGreaterThan(2);
    // disabled at the ends
    await expect(cardsOf(c0).first().locator('[data-ctl=up]')).toBeDisabled();
    await expect(cardsOf(c0).last().locator('[data-ctl=down]')).toBeDisabled();
    const down = cardsOf(c0).first().locator('[data-ctl=down]');
    await down.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => names(c0)).toEqual([before[1], before[0], ...before.slice(2)]);
    await expect(page.locator(':focus')).toHaveAttribute('data-ctl', 'down');
    expect(await page.evaluate(() => document.activeElement?.closest('.bc')?.querySelector('.pn')?.textContent?.replace(/^★ /, ''))).toBe(before[0]);
    await page.keyboard.press('Enter');
    await expect.poll(() => names(c0)).toEqual([before[1], before[2], before[0], ...before.slice(3)]);
    await expect(page.getByTestId('board-live')).toContainText(`${before[0]} is now on day 1, stop 3`);
    // up to the top: the button disables itself, focus moves to a live control of the same card
    const up = cardsOf(c0).nth(2).locator('[data-ctl=up]');
    await up.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await names(c0))[0]).toBe(before[0]);
    expect(await page.evaluate(() => document.activeElement?.closest('.bc')?.querySelector('.pn')?.textContent?.replace(/^★ /, ''))).toBe(before[0]);

    // Move to… Later via the keyboard
    const sel = cardsOf(c0).first().locator('[data-ctl=move]');
    await sel.focus();
    await page.keyboard.press('End');
    await expect(later(page).locator('.bc .pn')).toContainText([before[0]!]);
    expect(await page.evaluate(() => (document.activeElement as HTMLSelectElement | null)?.dataset.ctl)).toBe('move');
    expect(await page.evaluate(() => document.activeElement?.closest('.bc')?.querySelector('.pn')?.textContent?.replace(/^★ /, ''))).toBe(before[0]);
    await expect(later(page).locator('.bc').first().locator('[data-ctl=up]')).toHaveCount(0);
    await expect(page.getByTestId('board-live')).toContainText('moved to Later');
    // the Type select is labelled
    await expect(cardsOf(c0).first().getByLabel(/^Type for /)).toHaveCount(1);
  });

  test('tidy reorders, lock survives re-plan, overfilled day is late, reload keeps it', async ({ page }) => {
    await openBoard(page);
    const c0 = cols(page).nth(0);
    const orig = await names(c0);
    // scramble the day, then Tidy restores a shortest path (different from the scramble)
    await cardsOf(c0).first().locator('[data-ctl=down]').click();
    await cardsOf(c0).nth(1).locator('[data-ctl=down]').click();
    const scrambled = await names(c0);
    expect(scrambled).not.toEqual(orig);
    await c0.getByRole('button', { name: /^Tidy/ }).click();
    await expect.poll(() => names(c0)).not.toEqual(scrambled);
    // scramble again and lock the manual arrangement
    await cardsOf(c0).first().locator('[data-ctl=down]').click();
    const manual = await names(c0);
    const manualMeta = await metas(c0);
    const lock = c0.getByRole('button', { name: /^Lock/ });
    await lock.click();
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await expect(lock).toHaveText(/Locked/);
    await expect(lock).toHaveClass(/on/);
    // re-plan: the locked day is identical, the others may be re-planned
    await page.getByRole('button', { name: 'Re-plan unlocked days' }).click();
    await page.waitForTimeout(400);
    expect(await names(cols(page).nth(0))).toEqual(manual);
    expect(await metas(cols(page).nth(0))).toEqual(manualMeta);
    // a locked day still takes manual moves
    await cardsOf(cols(page).nth(1)).first().locator('[data-ctl=move]').selectOption({ label: 'Day 1' });
    await expect.poll(async () => (await names(cols(page).nth(0))).length).toBe(manual.length + 1);

    // overfill day 3 by moving every card of days 1 and 2 there
    for (const d of [0, 1]) {
      while ((await cardsOf(cols(page).nth(d)).count()) > 0) {
        await cardsOf(cols(page).nth(d)).first().locator('[data-ctl=move]').selectOption({ label: 'Day 3' });
      }
    }
    await expect(cols(page).nth(2).locator('.colh .tag.w')).toHaveText(/ late$/);

    // reload keeps the manual arrangement and the lock
    const day3 = await names(cols(page).nth(2));
    // the session is saved a moment after the last change: wait until it holds day 3's arrangement
    await expect
      .poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('detour:state:v1') ?? '{}').assignments?.[2]?.placeIds?.length ?? 0))
      .toBe(day3.length);
    await page.reload();
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: /^Board/ }).click();
    await expect(cols(page)).toHaveCount(3);
    expect(await names(cols(page).nth(2))).toEqual(day3);
    await expect(cols(page).nth(0).getByRole('button', { name: /^Lock/ })).toHaveAttribute('aria-pressed', 'true');
    expect(await cardsOf(cols(page).nth(0)).count()).toBe(0);
  });

  test('scroll positions are kept across a move; type override works', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openBoard(page);
    // pile cards into day 1 so its body scrolls
    for (const d of [1, 2]) {
      while ((await cardsOf(cols(page).nth(d)).count()) > 0) {
        await cardsOf(cols(page).nth(d)).first().locator('[data-ctl=move]').selectOption({ label: 'Day 1' });
      }
    }
    const body = cols(page).nth(0).getByTestId('board-colb');
    const scroll = page.getByTestId('board-cols');
    expect(await body.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    await body.evaluate((e) => (e.scrollTop = 160));
    await scroll.evaluate((e) => (e.scrollLeft = 120));
    const t0 = await body.evaluate((e) => e.scrollTop);
    expect(t0).toBeGreaterThan(100);
    // nudge a visible card (the middle of the viewport)
    const vis = await body.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return [...e.querySelectorAll('.bc')].findIndex((c) => c.getBoundingClientRect().top > r.top + 8 && c.getBoundingClientRect().bottom < r.bottom - 8);
    });
    expect(vis).toBeGreaterThan(0);
    const before = await names(cols(page).nth(0));
    await cardsOf(cols(page).nth(0)).nth(vis).locator('[data-ctl=down]').click();
    await expect.poll(async () => (await names(cols(page).nth(0)))[vis]).not.toBe(before[vis]);
    expect(Math.abs((await body.evaluate((e) => e.scrollTop)) - t0)).toBeLessThan(40);
    expect(await scroll.evaluate((e) => e.scrollLeft)).toBe(120);

    // type override through the invisible select on the thumbnail
    const c = cardsOf(cols(page).nth(0)).nth(vis);
    await c.getByLabel(/^Type for /).selectOption({ label: 'Café' });
    await expect(c.locator('.ps')).toContainText('Café');
    await page.screenshot({ path: `${SHOTS}/board-scroll-900.png` });
  });
});
