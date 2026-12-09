import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import { mockApis, takeout, type Mocks, type Spot } from './mocks';

const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });
test.use({ viewport: { width: 1440, height: 900 } });
test.setTimeout(120_000);

/** Invented places; three have a (generated) Wikipedia page image: white, black and mid-blue. */
const SP: Spot[] = [
  { name: 'Aster Test Museum', lat: 41.0100, lng: 28.9700, osm: { tourism: 'museum' }, photo: 'white' },
  { name: 'Birch Test Gallery', lat: 41.0112, lng: 28.9716, osm: { tourism: 'museum' }, photo: 'black' },
  { name: 'Cedar Test Cafe With A Rather Long Name That Wraps', lat: 41.0125, lng: 28.9730, osm: { amenity: 'cafe' }, photo: 'mid' },
  { name: 'Dune Test Kitchen', lat: 41.0140, lng: 28.9745, osm: { amenity: 'restaurant' } },
  { name: 'Elm Test Hall', lat: 41.0152, lng: 28.9760, osm: { tourism: 'museum' } },
  { name: 'Fir Test Garden', lat: 41.0165, lng: 28.9776, osm: { leisure: 'park' } },
  { name: 'Gum Test House', lat: 41.0178, lng: 28.9790, osm: { tourism: 'museum' } },
  { name: 'Hazel Test Bistro', lat: 41.0190, lng: 28.9805, osm: { amenity: 'restaurant' } },
];

const cols = (p: Page) => p.getByTestId('board-col');
const later = (p: Page) => p.getByTestId('board-later');
const cardsOf = (c: Locator) => c.locator('.bc');
const cardByName = (p: Page, name: string) => p.getByTestId('board-card').filter({ has: p.locator('.pn', { hasText: name }) });
const names = async (c: Locator) => (await c.locator('.bc .pn').allInnerTexts()).map((t) => t.replace(/^★ /, '').trim());

async function openBoard(page: Page, opts: { lookups: boolean; mocks?: (m: Mocks) => void | Promise<void> } = { lookups: true }): Promise<Mocks> {
  const m = await mockApis(page, { spots: SP });
  await opts.mocks?.(m);
  await page.goto('./');
  await page.locator('#file').setInputFiles(takeout(SP, []));
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('lookups-notice').getByRole('button', { name: opts.lookups ? 'OK' : 'Turn off' }).click();
  await page.locator('.crow').filter({ hasText: /Türkiye|Turkey/ }).first().click();
  await page.locator('.steps button', { hasText: 'Plan' }).click();
  await page.getByRole('button', { name: /^Board/ }).click();
  await expect(page.locator('#board')).toBeVisible();
  await expect(cols(page)).toHaveCount(3);
  return m;
}

/** WCAG relative luminance of an sRGB colour (0..255 channels). */
const lum = (r: number, g: number, b: number): number => {
  const f = (v: number): number => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

/**
 * Worst contrast between `el`'s text colour and the pixels behind it: the text is made transparent, the element's box is
 * screenshotted, and every pixel is compared with the (opaque) text colour.
 */
async function minContrast(page: Page, el: Locator): Promise<number> {
  const handle = await el.elementHandle();
  const info = await handle!.evaluate((e) => {
    const colour = getComputedStyle(e).color; // before the text is hidden
    const saved: Array<[HTMLElement, string, string]> = [];
    for (const n of [e, ...e.querySelectorAll<HTMLElement>('*')] as HTMLElement[]) {
      saved.push([n, n.style.color, n.style.textShadow]);
      n.style.color = 'transparent';
      n.style.textShadow = 'none';
    }
    (window as unknown as { __restore: () => void }).__restore = () => saved.forEach(([n, c, t]) => ((n.style.color = c), (n.style.textShadow = t)));
    const r = e.getBoundingClientRect();
    return { colour, x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await page.waitForTimeout(120);
  const png = await page.screenshot({ clip: { x: info.x, y: info.y, width: Math.max(1, info.w), height: Math.max(1, info.h) } });
  if (process.env.DBG_SHOTS) fs.writeFileSync(`${process.env.DBG_SHOTS}/clip-${Date.now()}.png`, png);
  await handle!.evaluate(() => (window as unknown as { __restore: () => void }).__restore());
  const m = /rgba?\((\d+), (\d+), (\d+)/.exec(info.colour)!;
  const lt = lum(Number(m[1]), Number(m[2]), Number(m[3]));
  const bytes = png.toString('base64');
  const lums = await page.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let lo = 1;
    let hi = 0;
    const f = (v: number): number => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    for (let i = 0; i < d.length; i += 4) {
      const l = 0.2126 * f(d[i]!) + 0.7152 * f(d[i + 1]!) + 0.0722 * f(d[i + 2]!);
      lo = Math.min(lo, l);
      hi = Math.max(hi, l);
    }
    return { lo, hi };
  }, bytes);
  const c = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  return Math.min(c(lt, lums.lo), c(lt, lums.hi));
}

/** Park every photo place in "Later" except `keep` (day index per place name): gives each day a known cover. */
async function arrange(page: Page, where: Record<string, number>): Promise<void> {
  for (const [name, day] of Object.entries(where)) {
    await cardByName(page, name).locator('[data-ctl=move]').selectOption({ value: String(day) });
    await expect((day < 0 ? later(page) : cols(page).nth(day)).locator('.bc .pn', { hasText: name })).toHaveCount(1);
  }
}

test.describe('board photo cards', () => {
  test('photo cards: image, white text over the scrim, credit link; placeholders without a photo; header backdrop follows the data', async ({ page }) => {
    const m = await openBoard(page);
    await expect(page.locator('[data-testid=board-card][data-photo=yes]')).toHaveCount(3, { timeout: 40_000 });
    expect(m.images.length).toBeGreaterThan(0);

    const aster = cardByName(page, 'Aster Test Museum');
    await expect(aster).toHaveClass(/pic/);
    const img = aster.locator('img.bci');
    await expect(img).toHaveAttribute('loading', 'lazy');
    await expect(img).toHaveAttribute('decoding', 'async');
    await expect(img).toHaveAttribute('width', /\d+/);
    expect(await img.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBeGreaterThan(0);
    expect(await img.evaluate((e) => getComputedStyle(e).objectFit)).toBe('cover');
    const box = (await aster.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(149);
    expect(box.width / box.height).toBeGreaterThan(1.3);
    // name and meta are white and sit inside the card, over the scrim
    const pn = aster.locator('.pn');
    expect(await pn.evaluate((e) => getComputedStyle(e).color)).toBe('rgb(255, 255, 255)');
    expect(await pn.getAttribute('dir')).toBe('auto');
    expect(await aster.locator('.bcs').evaluate((e) => getComputedStyle(e).backgroundImage)).toContain('linear-gradient');
    // credit: a focusable, labelled link to the Commons file page
    const credit = aster.getByRole('link', { name: 'Photo credit' });
    await expect(credit).toHaveAttribute('href', /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    await expect(credit).toHaveAttribute('target', '_blank');
    await credit.focus();
    await expect(credit).toBeFocused();
    // the long name wraps to two lines at most
    const cedar = cardByName(page, 'Cedar Test Cafe');
    expect(await cedar.locator('.pn').evaluate((e) => parseFloat(getComputedStyle(e).lineHeight) * 2 + 1 >= e.getBoundingClientRect().height)).toBe(true);

    // placeholder: no photo -> compact layout with the hatched strip and the type icon, no image
    const dune = cardByName(page, 'Dune Test Kitchen');
    await expect(dune).toHaveAttribute('data-photo', 'no');
    await expect(dune.locator('img')).toHaveCount(0);
    await expect(dune.locator('.ict.ph svg')).toBeVisible();
    await expect(dune.getByRole('link', { name: 'Photo credit' })).toHaveCount(0);

    // header backdrop exists exactly for the days that have a photo
    for (let i = 0; i < 3; i++) {
      const c = cols(page).nth(i);
      const withPhoto = await c.locator('.bc[data-photo=yes]').count();
      await expect(c.locator('.hbd[data-ready=yes]')).toHaveCount(withPhoto > 0 ? 1 : 0, { timeout: 10_000 });
    }
    await expect(page.locator('.hbd[data-ready=yes]').first()).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => (document.body.dataset.theme = t), theme);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/board-photos-${theme}-1440.png` });
    }
    await page.setViewportSize({ width: 900, height: 700 });
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => (document.body.dataset.theme = t), theme);
      await page.waitForTimeout(500);
      await page.screenshot({ path: `${SHOTS}/board-photos-${theme}-900.png` });
    }
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`text contrast >= 4.5 over a white photo and a black photo (${theme}): cards and day headers`, async ({ page }) => {
      await openBoard(page);
      await expect(page.locator('[data-testid=board-card][data-photo=yes]')).toHaveCount(3, { timeout: 40_000 });
      // each day gets exactly one photo place: white / black / mid
      await arrange(page, { 'Aster Test Museum': 0, 'Birch Test Gallery': 1, 'Cedar Test Cafe': 2 });
      await page.evaluate((t) => (document.body.dataset.theme = t), theme);
      await expect(page.locator('.hbd[data-ready=yes]')).toHaveCount(3, { timeout: 10_000 });
      await page.waitForTimeout(600);
      for (const name of ['Aster Test Museum', 'Birch Test Gallery', 'Cedar Test Cafe']) {
        const card = cardByName(page, name);
        await card.scrollIntoViewIfNeeded();
        for (const part of ['.pn', '.ps']) {
          const c = await minContrast(page, card.locator(part));
          expect(c, `${name} ${part}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      for (let i = 0; i < 3; i++) {
        const h = cols(page).nth(i).locator('.colh');
        for (const part of ['.dt', '.ps.mono', '.cst']) {
          const c = await minContrast(page, h.locator(part).first());
          expect(c, `day ${i + 1} header ${part}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  test('no day photo -> no backdrop; moving the photo places to Later removes every backdrop', async ({ page }) => {
    await openBoard(page);
    await expect(page.locator('[data-testid=board-card][data-photo=yes]')).toHaveCount(3, { timeout: 40_000 });
    await arrange(page, { 'Aster Test Museum': -1, 'Birch Test Gallery': -1, 'Cedar Test Cafe': -1 });
    await expect(page.locator('.hbd')).toHaveCount(0);
    // Later cards use the same photo card
    await expect(later(page).locator('.bc[data-photo=yes]')).toHaveCount(3);
    await expect(later(page).locator('.bc.pic [data-ctl=move]')).toHaveCount(3);
  });

  test('drag and drop and keyboard moves keep working on photo cards; focus follows the card', async ({ page }) => {
    await openBoard(page);
    await expect(page.locator('[data-testid=board-card][data-photo=yes]')).toHaveCount(3, { timeout: 40_000 });
    await arrange(page, { 'Aster Test Museum': 0, 'Birch Test Gallery': 0 });
    const c0 = cols(page).nth(0);
    const before = await names(c0);
    const birch = cardByName(page, 'Birch Test Gallery');
    await expect(birch).toHaveClass(/pic/);
    // keyboard: nudge the photo card; the same control of the same place keeps focus
    const down = birch.locator('[data-ctl=down]');
    const upOrDown = (await birch.locator('[data-ctl=down]').isDisabled()) ? 'up' : 'down';
    await birch.locator(`[data-ctl=${upOrDown}]`).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => names(c0)).not.toEqual(before);
    const f = await page.evaluate(() => ({ ctl: (document.activeElement as HTMLElement | null)?.dataset.ctl, name: document.activeElement?.closest('.bc')?.querySelector('.pn')?.textContent }));
    expect(f.name).toContain('Birch Test Gallery');
    expect(['up', 'down']).toContain(f.ctl);
    void down;
    // drag a photo card onto another day's body
    const moved = 'Aster Test Museum';
    const target = cols(page).nth(1);
    const n1 = (await names(target)).length;
    await cardByName(page, moved).dragTo(target.getByTestId('board-colb'), { targetPosition: { x: 150, y: 8 } });
    await expect.poll(async () => (await names(target)).length).toBe(n1 + 1);
    expect((await names(target)).includes(moved)).toBe(true);
    await expect(page.getByTestId('board-live')).toContainText(`${moved} is now on day 2`);
    // and onto a card: lands before it
    const first = (await names(target))[0]!;
    await cardByName(page, 'Birch Test Gallery').dragTo(target.locator('.bc').first());
    await expect.poll(async () => (await names(target))[0]).toBe('Birch Test Gallery');
    expect((await names(target)).includes(first)).toBe(true);
  });

  test('a photo that fails to load never leaves a blank card: the placeholder stays', async ({ page }) => {
    let asked = 0;
    await openBoard(page, {
      lookups: true,
      mocks: async () => {
        await page.route(/Special:FilePath/, (r) => {
          asked++;
          return r.fulfill({ status: 404, contentType: 'text/plain', body: 'gone' });
        });
      },
    });
    await expect.poll(() => asked, { timeout: 40_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(1000);
    await expect(page.locator('[data-testid=board-card][data-photo=yes]')).toHaveCount(0);
    await expect(page.locator('.bc .ict.ph svg').first()).toBeVisible();
    await expect(page.locator('.hbd[data-ready=yes]')).toHaveCount(0);
  });
});

test.describe('lookups off', () => {
  test('no image or wiki request at all; every card is a placeholder', async ({ page }) => {
    const hits: string[] = [];
    page.on('request', (r) => {
      if (/wikipedia\.org|wikidata\.org|wikimedia\.org|nominatim/.test(new URL(r.url()).host)) hits.push(r.url());
    });
    await openBoard(page, { lookups: false });
    await page.waitForTimeout(2500);
    expect(hits).toEqual([]);
    await expect(page.locator('[data-testid=board-card][data-photo=yes]')).toHaveCount(0);
    await expect(page.locator('img.bci')).toHaveCount(0);
    await expect(page.locator('.hbd')).toHaveCount(0);
    const n = await page.getByTestId('board-card').count();
    expect(n).toBeGreaterThan(3);
    await expect(page.locator('.bc .ict.ph svg')).toHaveCount(n);
  });
});

test.describe('keyboard focus under background updates', () => {
  test('8 consecutive keyboard moves keep focus on the moved place while photos and enrichment keep arriving', async ({ page }) => {
    // every enrichment / photo / routing answer arrives late and unevenly, so batches land between and during the moves
    let late = 0;
    await openBoard(page, {
      lookups: true,
      mocks: () =>
        page.route(/wikipedia\.org|wikidata\.org|wikimedia\.org|overpass|interpreter|nominatim|osrm|routing|open-meteo|router\./, async (r) => {
          await new Promise((res) => setTimeout(res, 120 + (late++ % 7) * 160));
          await r.fallback();
        }),
    });
    const c0 = cols(page).nth(0);
    const name = (await names(c0))[0]!;
    expect((await names(c0)).length).toBeGreaterThan(2);
    const where = (): Promise<string> =>
      page.evaluate((n) => {
        const cards = [...document.querySelectorAll<HTMLElement>('[data-testid=board-card]')];
        const el = cards.find((c) => c.querySelector('.pn')?.textContent?.replace(/^★ /, '').trim() === n);
        const col = el?.closest('[data-testid=board-col], [data-testid=board-later]');
        const list = col ? [...col.querySelectorAll('[data-testid=board-card]')] : [];
        const cols = [...document.querySelectorAll('[data-testid=board-col], [data-testid=board-later]')];
        return `${cols.indexOf(col as Element)}:${list.indexOf(el as Element)}`;
      }, name);
    /** The focused control belongs to `name`'s card and is the wanted kind (or, when that one is disabled, another live control). */
    const focused = (want: string): Promise<boolean> =>
      page.evaluate(
        ([n, w]) => {
          const a = document.activeElement as HTMLButtonElement | HTMLSelectElement | null;
          const card = a?.closest('.bc');
          if (!a || !card || card.querySelector('.pn')?.textContent?.replace(/^★ /, '').trim() !== n) return false;
          const nominal = card.querySelector<HTMLButtonElement>(`[data-ctl=${w}]`);
          return nominal && !nominal.disabled ? a === nominal : !(a as HTMLButtonElement).disabled && !!a.dataset.ctl;
        },
        [name, want] as const,
      );

    await cardsOf(c0).first().locator('[data-ctl=down]').focus();
    const ORDER = ['up', 'down', 'move'];
    const ctl = (): Promise<string | undefined> => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.ctl);
    /** Tab / Shift+Tab to the wanted control kind of the focused card, as a keyboard user would. */
    const reach = async (kind: string): Promise<void> => {
      for (let n = 0; n < 3 && (await ctl()) !== kind; n++) await page.keyboard.press(ORDER.indexOf(kind) > ORDER.indexOf((await ctl()) ?? 'up') ? 'Tab' : 'Shift+Tab');
      expect(await ctl()).toBe(kind);
    };
    // each step: [control kind used, key that moves the place]; the control after a move is the kind itself, or "down"
    // when "up" cannot be used any more (top of the day)
    const plan: Array<[string, string]> = [
      ['down', 'Enter'],
      ['down', 'Enter'],
      ['up', 'Enter'],
      ['up', 'Enter'], // reaches the top: "up" disables itself and focus must go to a live control of the same card
      ['move', 'End'], // Later
      ['move', 'Home'], // Day 1
      ['move', 'ArrowDown'], // Day 2
      ['move', 'End'], // Later again
    ];
    for (const [i, [kind, key]] of plan.entries()) {
      await reach(kind);
      const before = await where();
      await page.keyboard.press(key);
      await expect.poll(where, { message: `step ${i + 1} (${kind} ${key}): ${name} moved` }).not.toBe(before);
      await expect.poll(() => focused(kind), { message: `step ${i + 1} (${kind} ${key}): focus is on ${name}'s control` }).toBe(true);
    }
    await expect(page.getByTestId('board-live')).toContainText('moved to Later');
  });
});
