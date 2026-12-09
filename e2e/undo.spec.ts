import { expect, test, type Page } from '@playwright/test';
import { isolateNetwork, openSynthPlan, QUIET, synthTrip } from './helpers';

/** Invented trip only; the network is mocked/blocked so nothing re-times the plan by itself. */
const cols = (p: Page) => p.getByTestId('board-col');
const colNames = (p: Page, i: number) => cols(p).nth(i).locator('.bc .pn').allInnerTexts();
const colTimes = (p: Page, i: number) => cols(p).nth(i).locator('.colh .mono, .bc .ps').allInnerTexts();
const dayNames = (p: Page) =>
  p.getByTestId('plan-day').evaluateAll((els) => els.map((d) => [...d.querySelectorAll('.sr')].map((r) => (r.querySelector(':scope > span')?.textContent ?? '').replace(/^★\s*/, '').trim())));
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function moveTo(page: Page, name: string, day: string): Promise<void> {
  const row = page.getByRole('listitem', { name: new RegExp(`^${name},`) });
  await row.hover(); // the control is revealed on hover/focus on desktop
  await row.getByRole('combobox').selectOption({ label: day });
}

test.describe('undo / redo', () => {
  test('board drag: Ctrl+Z restores both columns and times, Ctrl+Shift+Z redoes', async ({ page }) => {
    await isolateNetwork(page);
    await openSynthPlan(page);
    await page.getByRole('button', { name: /^Board/ }).click();
    await expect(cols(page)).toHaveCount(3);
    const undoBtn = page.getByTestId('undo');
    await expect(undoBtn).toBeDisabled();
    const before = await Promise.all([0, 1].map(async (i) => [await colNames(page, i), await colTimes(page, i)]));
    const moved = before[0]![0]![0]!;
    await cols(page).nth(0).locator('.bc').first().dragTo(cols(page).nth(1).getByTestId('board-colb'), { targetPosition: { x: 150, y: 8 } });
    await expect.poll(() => colNames(page, 1)).toContain(moved);
    const after = await Promise.all([0, 1].map(async (i) => [await colNames(page, i), await colTimes(page, i)]));
    expect(after).not.toEqual(before);
    await expect(undoBtn).toBeEnabled();
    await expect(undoBtn).toHaveAttribute('title', `Undo: move ${moved} to Day 2`);
    await expect(page.getByTestId('undo-toast')).toContainText(`Moved ${moved} to Day 2`);
    await page.keyboard.press(`${mod}+z`);
    expect(await Promise.all([0, 1].map(async (i) => [await colNames(page, i), await colTimes(page, i)]))).toEqual(before);
    await expect(page.getByTestId('undo-live')).toHaveText(`Undid: move ${moved} to Day 2`);
    // focus is on the moved place's control (it is back in column 1)
    await expect(cols(page).nth(0).locator('.bc').first().locator('[data-ctl=move]')).toBeFocused();
    await page.keyboard.press(`${mod}+Shift+z`);
    expect(await Promise.all([0, 1].map(async (i) => [await colNames(page, i), await colTimes(page, i)]))).toEqual(after);
    await page.keyboard.press(`${mod}+z`);
    await page.keyboard.press(`${mod}+y`);
    expect(await colNames(page, 1)).toEqual(after[1]![0]);
  });

  test('several undos, then redos; a new action clears redo; buttons name the action', async ({ page }) => {
    await isolateNetwork(page);
    await openSynthPlan(page);
    const start = await dayNames(page);
    const [a, b] = [start[0]![0]!, start[0]![1]!];
    await moveTo(page, a, 'Day 2');
    const s1 = await dayNames(page);
    await moveTo(page, b, 'Day 3');
    const s2 = await dayNames(page);
    expect(s2).not.toEqual(s1);
    await page.getByTestId('undo').click();
    expect(await dayNames(page)).toEqual(s1);
    await page.getByTestId('undo').click();
    expect(await dayNames(page)).toEqual(start);
    await expect(page.getByTestId('undo')).toBeDisabled();
    await expect(page.getByTestId('redo')).toHaveAttribute('title', `Redo: move ${a} to Day 2`);
    await page.getByTestId('redo').click();
    await page.getByTestId('redo').click();
    expect(await dayNames(page)).toEqual(s2);
    await page.getByTestId('undo').click();
    await moveTo(page, b, 'Later');
    await expect(page.getByTestId('redo')).toBeDisabled();
  });

  test('a setup change (with its automatic re-plan) is one step; undo restores the previous plan', async ({ page }) => {
    await isolateNetwork(page);
    await openSynthPlan(page, 14, 'setup');
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    const start = await dayNames(page);
    expect(start).toHaveLength(3);
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await page.getByRole('button', { name: 'More days' }).click();
    await expect(page.getByTestId('days')).toHaveText('4');
    await page.keyboard.press(`${mod}+z`);
    await expect(page.getByTestId('days')).toHaveText('3');
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    expect(await dayNames(page)).toEqual(start);
  });

  test('history survives a reload', async ({ page }) => {
    await isolateNetwork(page);
    await openSynthPlan(page);
    const start = await dayNames(page);
    await moveTo(page, start[0]![0]!, 'Day 3');
    const moved = await dayNames(page);
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('detour:history:v1')?.length ?? 0)).toBeGreaterThan(10);
    expect(await page.evaluate(() => localStorage.getItem('detour:history:v1'))).toBeNull();
    await page.reload();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    expect(await dayNames(page)).toEqual(moved);
    await expect(page.getByTestId('undo')).toBeEnabled();
    await page.getByTestId('undo').click();
    expect(await dayNames(page)).toEqual(start);
    await page.getByTestId('redo').click();
    expect(await dayNames(page)).toEqual(moved);
  });

  test('undo after a background re-time keeps the user order', async ({ page }) => {
    test.setTimeout(120_000);
    const rad = (d: number): number => (d * Math.PI) / 180;
    const hav = (a: number[], b: number[]): number => {
      const x = Math.sin(rad(b[1]! - a[1]!) / 2) ** 2 + Math.cos(rad(a[1]!)) * Math.cos(rad(b[1]!)) * Math.sin(rad(b[0]! - a[0]!) / 2) ** 2;
      return 2 * 6371008.8 * Math.asin(Math.sqrt(x));
    };
    let answered = 0;
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)(?!routing\.openstreetmap\.de)/, (r) => r.abort());
    await page.route('https://routing.openstreetmap.de/**', async (route) => {
      const url = route.request().url();
      const cors = { 'access-control-allow-origin': '*', 'content-type': 'application/json' };
      if (!url.includes('/table/')) return route.abort();
      await new Promise((r) => setTimeout(r, 2500));
      const foot = url.includes('routed-foot');
      const p = url.split('/driving/')[1]!.split('?')[0]!.split(';').map((q) => q.split(',').map(Number));
      const list = (k: string): number[] | undefined => new RegExp(`${k}=([\\d;]+)`).exec(url)?.[1]?.split(';').map(Number);
      const src = list('sources') ?? p.map((_, i) => i);
      const dst = list('destinations') ?? p.map((_, i) => i);
      const m = (i: number, j: number): number => (i === j ? 0 : hav(p[i]!, p[j]!) * 1.1);
      answered++;
      return route.fulfill({ headers: cors, body: JSON.stringify({ code: 'Ok', distances: src.map((i) => dst.map((j) => m(i, j))), durations: src.map((i) => dst.map((j) => m(i, j) / (foot ? 1.4 : 11))) }) });
    });
    await page.goto(QUIET);
    await page.locator('#file').setInputFiles(synthTrip(14));
    await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
    await page.locator('.crow').first().click();
    await page.locator('.steps button', { hasText: 'Trip setup' }).click();
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
    const start = await dayNames(page);
    await moveTo(page, start[0]![0]!, 'Day 2');
    const s1 = await dayNames(page);
    await moveTo(page, start[1]![0]!, 'Day 3');
    const s2 = await dayNames(page);
    const times = (): Promise<string[]> => page.getByTestId('times').allInnerTexts();
    const t0 = await times();
    await expect.poll(() => answered, { timeout: 60_000 }).toBeGreaterThan(0);
    await expect.poll(times, { timeout: 30_000 }).not.toEqual(t0); // real road times were applied to the user's order
    expect(await dayNames(page)).toEqual(s2);
    await page.getByTestId('undo').click();
    expect(await dayNames(page)).toEqual(s1);
    const t1 = await times();
    expect(t1).not.toEqual(t0);
    await page.getByTestId('redo').click();
    expect(await dayNames(page)).toEqual(s2);
  });
});
