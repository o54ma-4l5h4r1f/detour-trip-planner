import { expect, test, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import { openSynthPlan, QUIET, quietUrl, synthTrip } from './helpers';

/**
 * Design-review fixes (native controls in dark, contrast, overlaps, popup placement, focus rings, dir="auto").
 * Dev server, enrichment off, invented data only. Every check runs in both themes.
 */
const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPj/HwAEOgJ4G5lPMgAAAABJRU5ErkJggg==', 'base64');

/** In-page helpers: colour parsing, translucent flattening over the nearest opaque ancestor, WCAG contrast. */
const HELPERS = `
window.__c = (() => {
  const parse = (c) => {
    let m = c.match(/rgba?\\(([^)]+)\\)/);
    if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]]; }
    m = c.match(/color\\(srgb ([\\d.]+) ([\\d.]+) ([\\d.]+)(?: \\/ ([\\d.]+))?\\)/);
    if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] === undefined ? 1 : +m[4]];
    return [0, 0, 0, 0];
  };
  const over = (t, b) => [t[0] * t[3] + b[0] * (1 - t[3]), t[1] * t[3] + b[1] * (1 - t[3]), t[2] * t[3] + b[2] * (1 - t[3]), 1];
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = (el) => {
    const layers = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
    }
    let bg = parse(getComputedStyle(document.body).backgroundColor);
    if (bg[3] < 1) bg = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  };
  const opacity = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
  const contrastOf = (el, bgEl) => {
    const bg = bgOf(bgEl || el);
    const fg = parse(getComputedStyle(el).color);
    fg[3] *= opacity(el);
    return +ratio(over(fg, bg), bg).toFixed(2);
  };
  const optionContrast = (o) => { const bg = bgOf(o); return +ratio(over(parse(getComputedStyle(o).color), bg), bg).toFixed(2); };
  return { parse, over, ratio, bgOf, contrastOf, optionContrast };
})();
`;

type Helpers = { contrastOf(a: Element, b?: Element): number; bgOf(e: Element): number[]; optionContrast(o: Element): number };
declare global {
  interface Window {
    __c: Helpers;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(HELPERS);
  // nothing leaves the machine: map tiles are blank images, every other third-party request is refused
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) =>
    r.request().resourceType() === 'image' ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.abort(),
  );
});

const useTheme = (page: Page, theme: 'light' | 'dark'): Promise<void> => page.addInitScript((t) => localStorage.setItem('detour:theme', t), theme);
const setStore = (page: Page, patch: Record<string, unknown>): Promise<unknown> =>
  // the app's own module instance (Vite may have stamped its URL with ?t=...)
  page.evaluate(
    `import(performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\\/src\\/state\\/store\\.ts/.test(n)) ?? '/src/state/store.ts').then((m) => m.useStore.setState(${JSON.stringify(patch)}))`,
  );
/** Text contrast of an element on its flattened background; `onParent` measures against the parent's background (a child span on a coloured pin). */
const contrast = (loc: Locator, onParent = false): Promise<number> => loc.evaluate((el, p) => window.__c.contrastOf(el, p ? el.parentElement! : el), onParent);
const rectOf = (loc: Locator): Promise<{ x: number; y: number; w: number; h: number; r: number; b: number }> =>
  loc.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom };
  });
type Box = { x: number; y: number; r: number; b: number };
const intersects = (a: Box, b: Box): boolean => a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;
const step = (page: Page, name: string): Promise<void> => page.locator('.steps button', { hasText: name }).click();
const dirsOf = (page: Page, sel: string): Promise<string[]> => page.locator(sel).evaluateAll((els) => els.map((e) => e.getAttribute('dir') ?? '(none)'));

/** Invented Discover candidates (Overpass only; the other public sources answer "nothing"). */
async function mockDiscover(page: Page): Promise<void> {
  const json = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
  const els = [
    { type: 'node', id: 2001, lat: 41.004, lon: 28.97, tags: { name: 'Orchard Test Museum', tourism: 'museum', opening_hours: 'Mo-Su 09:00-17:00', website: 'https://museum.example.test/', wikipedia: 'en:Orchard Test Museum' } },
    { type: 'node', id: 2002, lat: 41.008, lon: 28.96, tags: { name: 'Corner Test Cafe', amenity: 'cafe', opening_hours: 'Mo-Su 08:00-23:00' } },
    { type: 'node', id: 2003, lat: 41.01, lon: 28.985, tags: { name: 'Lantern Test Park', leisure: 'park' } },
  ];
  await page.route(/\/interpreter(\?|$)/, (route) => {
    const q = new URLSearchParams(route.request().postData() ?? '').get('data') ?? '';
    const radius = Number(/around:(\d+)/.exec(q)?.[1] ?? 0);
    return route.fulfill({ status: 200, headers: json, body: JSON.stringify({ elements: radius < 1000 ? [] : els }) });
  });
  await page.route(/(nominatim\.openstreetmap\.org|query\.wikidata\.org|wikidata\.org\/w\/api|wikipedia\.org)/, (r) =>
    r.fulfill({ status: 200, headers: json, body: r.request().url().includes('query.wikidata') ? '{"results":{"bindings":[]}}' : '{"query":{"pages":[]}}' }),
  );
}

async function toDiscover(page: Page): Promise<void> {
  await openSynthPlan(page, 14, 'setup');
  await step(page, 'Discover');
  await expect(page.locator('#panel h1')).toHaveText('Find more to add');
}
async function openSheet(page: Page): Promise<void> {
  await expect(page.locator('#dres .rc:not(.sk)').first()).toBeVisible({ timeout: 20_000 });
  await page.locator('#dres .rc:not(.sk) .pn').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForTimeout(900);
}

for (const theme of ['light', 'dark'] as const) {
  test.describe(`design fixes (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await useTheme(page, theme);
    });

    test('native controls: color-scheme, select and option contrast on Setup, Plan, popup, Board, Discover sheet', async ({ page }) => {
      await mockDiscover(page);
      await openSynthPlan(page, 14, 'setup');
      await expect(page.locator('body')).toHaveAttribute('data-theme', theme);
      type Row = { what: string; scheme: string; closed: number; options: number[]; bad: string[] };
      const scan = (where: string): Promise<Row[]> =>
        page.evaluate((w) => {
          const dark = document.body.dataset.theme === 'dark';
          return [...document.querySelectorAll('select')].map((s) => {
            const opts = [...s.querySelectorAll('option')];
            const thumb = !!s.closest('.ict'); // the board thumbnail select is invisible: only its options matter
            const hidden = getComputedStyle(s).opacity === '0' && !thumb; // a row's Move-to select before hover
            const cs = (e: Element): string => getComputedStyle(e).colorScheme;
            return {
              what: `${w}:${s.id || s.getAttribute('aria-label') || s.className}`,
              scheme: cs(s),
              closed: thumb || hidden ? 99 : window.__c.contrastOf(s),
              options: opts.map((o) => window.__c.optionContrast(o)), // the option list is drawn by the browser: the select's own opacity does not apply
              bad: dark ? [cs(s), ...opts.map(cs)].filter((x) => !x.includes('dark')) : [],
            };
          });
        }, where);
      const rows: Row[] = [];
      rows.push(...(await scan('setup')));
      expect(rows.some((r) => r.what.includes('stay-at-place'))).toBe(true);
      await step(page, 'Plan');
      await expect(page.getByTestId('plan-day').first()).toBeVisible();
      await page.locator('.sr').first().hover(); // the row's Move-to select is revealed on hover
      rows.push(...(await scan('plan')));
      await page.locator('.sr').first().click();
      await expect(page.locator('.leaflet-popup select')).toHaveCount(2);
      await page.waitForTimeout(600); // the popup fades in
      rows.push(...(await scan('popup')));
      await page.getByRole('button', { name: 'open the planning board' }).click();
      await expect(page.getByTestId('board-col').first()).toBeVisible();
      rows.push(...(await scan('board')));
      await step(page, 'Discover');
      await expect(page.locator('#panel h1')).toHaveText('Find more to add');
      // a saved place on the map: its sheet has the "Schedule on" select in the footer
      await page.locator('.leaflet-marker-icon[title^="Testplace"]').first().click({ force: true });
      await expect(page.getByRole('dialog')).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Schedule on' })).toBeVisible();
      rows.push(...(await scan('sheet')));
      expect(rows.length).toBeGreaterThan(8);
      for (const r of rows) {
        expect(r.bad, `${r.what} color-scheme ${r.scheme}`).toEqual([]);
        expect(r.closed, `${r.what} closed state`).toBeGreaterThanOrEqual(4.5);
        for (const c of r.options) expect(c, `${r.what} option`).toBeGreaterThanOrEqual(4.5);
      }
      if (theme === 'dark') {
        expect(await page.evaluate(() => getComputedStyle(document.body).colorScheme)).toBe('dark');
        expect(await page.evaluate(() => getComputedStyle(document.querySelector('.pbody')!).colorScheme)).toBe('dark');
      }
    });

    test('accent and day-colour text reaches 4.5:1; warn notes reach 4.5:1', async ({ page }) => {
      await openSynthPlan(page, 14, 'plan');
      const ratios: Record<string, number[]> = {};
      const put = (k: string, v: number): void => void (ratios[k] ??= []).push(v);
      for (const loc of await page.locator('[data-testid=plan-day] .dn').all()) put('.dn', await contrast(loc));
      for (const loc of await page.locator('.pin.num > span').all()) put('.pin.num', await contrast(loc, true));
      put('.skip', await contrast(page.locator('.skip')));
      // popup: active Must-see
      await page.locator('.sr').first().click();
      await page.locator('.leaflet-popup .acts button', { hasText: 'Must-see' }).click();
      await expect(page.locator('.leaflet-popup .acts button.on')).toHaveCount(1);
      put('.pop button.on', await contrast(page.locator('.leaflet-popup .acts button.on').first()));
      // injected, deterministic uses: warn notes / tags / hours marker, "Sleeps at" tag, a mini stepper
      await page.evaluate(() => {
        document
          .querySelector('#panel .pbody')!
          .insertAdjacentHTML(
            'beforeend',
            '<div class="note" id="t-note">Warn note</div><span class="tag w" id="t-tag">late</span><span class="tag x" id="t-x">Sleeps at Test</span><div class="sl"><div class="sr"><em id="t-em">hours</em></div></div>',
          );
      });
      for (const id of ['#t-note', '#t-tag', '#t-em']) put(`warn ${id}`, await contrast(page.locator(id)));
      put('.tag.x', await contrast(page.locator('#t-x')));
      for (const [k, list] of Object.entries(ratios)) for (const v of list) expect(v, k).toBeGreaterThanOrEqual(4.5);
      expect(ratios['.dn']!.length).toBeGreaterThan(1);
      expect(ratios['.pin.num']!.length).toBeGreaterThan(5);
    });

    test('Explore selection badge, chip counts, pick bar, candidate pill, Board quiet controls and Tidy "on" reach 4.5:1', async ({ page }) => {
      await mockDiscover(page);
      await openSynthPlan(page, 14, 'setup');
      await step(page, 'Explore');
      await expect(page.locator('.crow.on .cc')).toBeVisible();
      expect(await contrast(page.locator('.crow.on .cc'))).toBeGreaterThanOrEqual(4.5);
      await page.locator('.crow').first().hover();
      await page.locator('.crow .cc').first().click({ trial: true });
      // city chips (the counts are the low-contrast part)
      const chip = page.locator('.chip:not(.on) span').first();
      if (await chip.count()) expect(await contrast(chip)).toBeGreaterThanOrEqual(4.5);
      // pick mode bar
      await step(page, 'Trip setup');
      await page.getByRole('button', { name: /^Move stay 1/ }).click();
      await expect(page.locator('#pickbar')).toBeVisible();
      expect(await contrast(page.locator('#pickbar'))).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: `${SHOTS}/design-pickbar-${theme}-1440.png` });
      await page.keyboard.press('Escape');
      // selected candidate pill
      await step(page, 'Discover');
      await openSheet(page);
      await expect(page.locator('.cand.sel')).toBeVisible();
      expect(await contrast(page.locator('.cand.sel'))).toBeGreaterThanOrEqual(4.5);
      // Board: quiet controls at rest, Tidy on
      await step(page, 'Plan');
      await page.getByRole('button', { name: 'open the planning board' }).click();
      await expect(page.getByTestId('board-col').first()).toBeVisible();
      await page.mouse.move(0, 0);
      expect(await contrast(page.locator('.bq button:not(:disabled)').first())).toBeGreaterThanOrEqual(4.5);
      expect(await page.locator('.bq').first().evaluate((el) => getComputedStyle(el).opacity)).toBe('0.75');
      const tidy = page.getByRole('button', { name: /Tidy/ }).first();
      await tidy.click();
      const on = page.locator('.cb.on').first();
      if (await on.count()) expect(await contrast(on)).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: `${SHOTS}/design-board-${theme}-1440.png` });
    });

    test('the road-times note is inside the card; Dismiss is hit-testable and keyboard-reachable', async ({ page }) => {
      await openSynthPlan(page, 14, 'plan');
      await setStore(page, { travelNote: 1, travelNoteSeen: 0 });
      const note = page.getByTestId('travel-note');
      await expect(note).toBeVisible();
      expect(await note.evaluate((el) => !!el.closest('.card'))).toBe(true);
      const dismiss = note.getByRole('button', { name: 'Dismiss' });
      const hit = await dismiss.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      });
      expect(hit).toBe(true);
      expect(await contrast(note)).toBeGreaterThanOrEqual(4.5);
      expect(await contrast(dismiss)).toBeGreaterThanOrEqual(4.5);
      expect(await note.evaluate((el) => window.__c.bgOf(el)[3])).toBe(1);
      await dismiss.focus();
      await page.keyboard.press('Enter');
      await expect(note).toHaveCount(0);
    });

    test('"trip too large" note is opaque and never overlaps the panel footer button or the board', async ({ page }) => {
      await openSynthPlan(page, 14, 'plan');
      await page.waitForTimeout(300);
      await setStore(page, { persistFailed: true });
      const note = page.getByTestId('persist-note');
      await expect(note).toBeVisible();
      expect(await note.evaluate((el) => window.__c.bgOf(el)[3])).toBe(1);
      expect(await note.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toMatch(/rgba\(.*, 0\.\d+\)/);
      await page.waitForTimeout(400);
      const a = await rectOf(note);
      for (const sel of ['#panel .pfoot .btn', '#panel .pfoot', '#panel .card']) {
        const b = await rectOf(page.locator(sel).first());
        expect(intersects(a, b), `note vs ${sel}`).toBe(false);
      }
      expect(await contrast(note)).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: `${SHOTS}/design-persist-${theme}-1440.png` });
      await page.getByRole('button', { name: 'open the planning board' }).click();
      await expect(page.getByTestId('board-col').first()).toBeVisible();
      await page.waitForTimeout(400);
      expect(intersects(await rectOf(note), await rectOf(page.locator('#board'))), 'note vs board').toBe(false);
    });

    for (const width of [900, 1100, 1440]) {
      test(`Discover sheet leaves the zoom control and attribution free at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await mockDiscover(page);
        await toDiscover(page);
        await openSheet(page);
        const sheet = await rectOf(page.locator('#sheet .card'));
        for (const sel of ['.leaflet-control-zoom', '.leaflet-control-attribution']) {
          const r = await rectOf(page.locator(sel));
          expect(intersects(r, sheet), `${sel} vs sheet at ${width}`).toBe(false);
          expect(r.x).toBeGreaterThanOrEqual(0);
        }
        const hit = await page.locator('.leaflet-control-zoom-in').evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        expect(hit).toBe(true);
        if (width !== 1100) await page.screenshot({ path: `${SHOTS}/design-sheet-${theme}-${width}.png` });
      });
    }

    for (const width of [900, 1440]) {
      test(`popup opened from a list row lies fully in the visible map at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 800 });
        await openSynthPlan(page, 14, 'setup');
        await step(page, 'Explore');
        await expect(page.locator('.prow').first()).toBeVisible();
        await page.locator('.prow').nth(2).click();
        const pop = page.locator('.leaflet-popup-content-wrapper');
        await expect(pop).toBeVisible();
        let last = '';
        await expect
          .poll(
            async () => {
              const r = await rectOf(pop);
              const s = `${Math.round(r.x)},${Math.round(r.y)}`;
              const same = s === last;
              last = s;
              return same;
            },
            { intervals: [300, 300, 300], timeout: 10_000 },
          )
          .toBe(true);
        const p = await rectOf(pop);
        const card = await rectOf(page.locator('#panel .card'));
        expect(p.x, 'right of the panel').toBeGreaterThanOrEqual(card.r);
        expect(p.r, 'inside the viewport').toBeLessThanOrEqual(width);
        expect(p.y, 'below the top bar').toBeGreaterThanOrEqual(60);
        expect(p.b).toBeLessThanOrEqual(800);
        await page.screenshot({ path: `${SHOTS}/design-popup-${theme}-${width}.png` });
      });
    }

    test('name elements carry dir="auto"', async ({ page }) => {
      await mockDiscover(page);
      await openSynthPlan(page, 14, 'setup');
      await step(page, 'Explore');
      expect(new Set(await dirsOf(page, '.prow .pn'))).toEqual(new Set(['auto']));
      expect(new Set(await dirsOf(page, '.prow .ps'))).toEqual(new Set(['auto']));
      expect(new Set(await dirsOf(page, '.chips bdi'))).toEqual(new Set(['auto']));
      await page.locator('.prow').first().click();
      await expect(page.locator('.leaflet-popup h3')).toBeVisible();
      expect(await dirsOf(page, '.leaflet-popup h3')).toEqual(['auto']);
      expect(await dirsOf(page, '.leaflet-popup .ps')).toEqual(['auto']);
      await step(page, 'Trip setup');
      expect(new Set(await dirsOf(page, '[data-testid=stay-row] .pn'))).toEqual(new Set(['auto']));
      await step(page, 'Plan');
      expect(new Set(await dirsOf(page, '.sr > span:not(.mv)'))).toEqual(new Set(['auto']));
      await page.locator('[data-testid=plan-day] .dh').first().click();
      await expect(page.locator('.stop .pn').first()).toBeVisible();
      expect(new Set(await dirsOf(page, '.stop .pn'))).toEqual(new Set(['auto']));
      await page.getByRole('button', { name: /^Board/ }).click();
      await expect(page.getByTestId('board-col').first()).toBeVisible();
      expect(new Set(await dirsOf(page, '.bc .pn'))).toEqual(new Set(['auto']));
      expect(new Set(await dirsOf(page, '.bc .ps'))).toEqual(new Set(['auto']));
      await step(page, 'Discover');
      await openSheet(page);
      expect(await dirsOf(page, '#sheet-title')).toEqual(['auto']);
      expect(new Set(await dirsOf(page, '#dres .rc .pn'))).toEqual(new Set(['auto']));
    });

    test('focus rings are visible: map container, stepper, mini buttons, zoom, text inputs', async ({ page }) => {
      await openSynthPlan(page, 14, 'setup');
      await page.evaluate(() => {
        document.querySelector('#panel .pbody')!.insertAdjacentHTML('beforeend', '<div class="ps" id="t-ps"><span class="mini"><button type="button">+</button></span></div>');
      });
      const ring = async (loc: Locator): Promise<{ style: string; width: string; offset: number }> => {
        await page.keyboard.press('Shift'); // keyboard modality: programmatic focus then matches :focus-visible
        await loc.focus();
        return loc.evaluate((el) => {
          const cs = getComputedStyle(el);
          return { style: cs.outlineStyle, width: cs.outlineWidth, offset: parseFloat(cs.outlineOffset) };
        });
      };
      for (const sel of ['#map', '.stepper button', '.leaflet-control-zoom-in', '#t-ps .mini button']) {
        const r = await ring(page.locator(sel).first());
        expect(r.style, sel).toBe('solid');
        expect(r.offset, `${sel} ring is drawn inside the clipping box`).toBeLessThan(0);
      }
      for (const sel of ['#set-start', '#set-end']) {
        const r = await ring(page.locator(sel));
        expect(r.style, sel).toBe('solid');
        expect(r.width, sel).toBe('2px');
      }
    });

    test('enrichment prompt is one start-aligned wrapping line with a 6px gap', async ({ page }) => {
      await page.goto('./');
      await page.locator('#file').setInputFiles(synthTrip(14));
      await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
      await page.locator('.crow').first().click();
      const row = page.locator('[data-testid=enrich-status] .enrich-row').first();
      await expect(row).toContainText('Place lookups need your OK');
      expect(await row.innerText()).not.toContain('—');
      const css = await row.evaluate((el) => {
        const cs = getComputedStyle(el);
        const kids = [...el.children].map((c) => c.getBoundingClientRect());
        return { jc: cs.justifyContent, gap: cs.columnGap, firstLeft: kids[0]!.left - el.getBoundingClientRect().left, tops: kids.map((k) => Math.round(k.top)) };
      });
      expect(css.jc).toMatch(/start/);
      expect(css.gap).toBe('6px');
      expect(css.firstLeft).toBeLessThan(4);
      expect(Math.max(...css.tops) - Math.min(...css.tops)).toBeLessThanOrEqual(3); // one line (baseline-aligned children differ by a pixel or two)
    });

    test('Import privacy paragraph has spacing above it', async ({ page }) => {
      await page.goto(QUIET);
      await expect(page.locator('.imp ol')).toBeVisible();
      const gap = await page.evaluate(() => {
        const ol = document.querySelector('.imp ol')!;
        return (ol.nextElementSibling as HTMLElement).getBoundingClientRect().top - ol.getBoundingClientRect().bottom;
      });
      expect(gap).toBeGreaterThanOrEqual(20);
      await page.screenshot({ path: `${SHOTS}/design-import-${theme}-1440.png` });
    });

    test('Discover at 900: slider numbers share a baseline; sheet keeps "Walk 4 min · 309 m" together and shows the icon placeholder', async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 800 });
      await mockDiscover(page);
      await toDiscover(page);
      await expect(page.locator('#dres .rc:not(.sk)').first()).toBeVisible({ timeout: 20_000 });
      const ys = await page.locator('.field.aligned .big').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
      expect(ys.length).toBe(2);
      expect(ys[0]).toBe(ys[1]);
      await page.screenshot({ path: `${SHOTS}/design-discover-${theme}-900.png` });
      await openSheet(page);
      const hero = page.getByTestId('sheet-hero');
      await expect(hero.locator('svg').first()).toBeVisible();
      await expect(hero).not.toContainText('No photo');
      const nw = page.locator('#sheet .fact', { hasText: 'Nearest saved place' }).locator('.nowrap');
      await expect(nw).toBeVisible();
      expect(await nw.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)))).toBe(1);
      await page.screenshot({ path: `${SHOTS}/design-sheet-hero-${theme}-900.png` });
    });

    test('hours table, links and error / empty states are readable', async ({ page }) => {
      await mockDiscover(page);
      await toDiscover(page);
      await openSheet(page);
      // weekly hours and links
      const hoursBtn = page.getByRole('button', { name: /Weekly hours/ });
      if (await hoursBtn.count()) {
        await hoursBtn.click();
        for (const f of await page.locator('#sheet .fact').all()) expect(await contrast(f.locator('b').first())).toBeGreaterThanOrEqual(4.5);
      }
      for (const a of await page.locator('#sheet a.link').all()) expect(await contrast(a)).toBeGreaterThanOrEqual(4.5);
      await page.screenshot({ path: `${SHOTS}/design-sheet-hours-${theme}-1440.png` });
      // empty results: a search that matches nothing
      await page.getByRole('button', { name: 'Close' }).click();
      await page.locator('#dq').fill('zzzzzz-no-such-place');
      await expect(page.locator('#dres')).toContainText('Nothing matches', { timeout: 40_000 });
      for (const el of await page.locator('#dres .mute, #dres p').all()) if (await el.isVisible()) expect(await contrast(el)).toBeGreaterThanOrEqual(4.5);
    });

    test('screenshots: Setup and Plan overview with the road-times note (1440 and 900)', async ({ page }) => {
      await openSynthPlan(page, 14, 'setup');
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: 800 });
        await step(page, 'Trip setup');
        await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
        await page.waitForTimeout(900);
        await page.screenshot({ path: `${SHOTS}/design-setup-${theme}-${width}.png` });
        await step(page, 'Plan');
        await expect(page.getByTestId('plan-day').first()).toBeVisible();
        await setStore(page, { travelNote: 1, travelNoteSeen: 0 });
        await expect(page.getByTestId('travel-note')).toBeVisible();
        await page.waitForTimeout(800);
        await page.screenshot({ path: `${SHOTS}/design-plan-${theme}-${width}.png` });
        await setStore(page, { travelNoteSeen: 1 });
      }
    });

    test('shared-trip confirm and error cards, and the halo tooltip, are readable', async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await openSynthPlan(page, 14, 'plan');
      await page.getByRole('button', { name: 'Trip ▾' }).click();
      await page.getByRole('menuitem', { name: 'Copy share link' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Link copied' }).first()).toBeAttached();
      const url = await page.evaluate(() => navigator.clipboard.readText());
      const p2 = await context.newPage();
      await p2.addInitScript(HELPERS);
      await useTheme(p2, theme);
      await p2.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
      await p2.goto(quietUrl(url));
      const card = p2.getByTestId('share-confirm');
      await expect(card).toBeVisible();
      await p2.waitForTimeout(500);
      const cts = [await contrast(card), await contrast(card.locator('.mute')), await contrast(card.locator('b').first())];
      for (const c of cts) expect(c).toBeGreaterThanOrEqual(4.5);
      await card.getByRole('button', { name: 'Open trip' }).evaluate((el) => {
        const ratio = window.__c.contrastOf(el);
        if (ratio < 4.5) throw new Error(`Open trip button ${ratio}`);
      });
      await p2.screenshot({ path: `${SHOTS}/design-share-confirm-${theme}-1440.png` });
      await p2.goto(QUIET + '#t=AAAAnotavalidpayload');
      const err = p2.getByTestId('share-error');
      await expect(err).toBeVisible();
      expect(await contrast(err)).toBeGreaterThanOrEqual(4.5);
      expect(await contrast(err.getByRole('button', { name: 'Dismiss' }))).toBeGreaterThanOrEqual(4.5);
      await p2.close();
      // Leaflet tooltips (the border / stay hover labels) are ink-on-paper pills
      await step(page, 'Trip setup');
      const tip = await page.evaluate(() => {
        const el = document.createElement('div');
        el.className = 'leaflet-tooltip halo';
        el.textContent = 'Halo tooltip';
        document.querySelector('.leaflet-tooltip-pane')!.appendChild(el);
        return window.__c.contrastOf(el);
      });
      expect(tip).toBeGreaterThanOrEqual(4.5);
    });
  });
}
