import { devices, expect, test, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import { QUIET, synthTrip } from './helpers';
import { cspViolations, watchPage } from './security';

/**
 * Phone layout (<= 600 px): iPhone 13 and a small Android profile, touch input, invented data, mocked network.
 * Flow: import -> select country -> Discover -> setup (days, stay pick) -> plan -> day (move a stop, dwell) -> board (swipe, move to
 * Later) -> Trip menu export. Every screen is audited (no horizontal overflow, touch targets >= 44 px, text >= 12 px,
 * inputs >= 16 px, contrast) in both themes and screenshotted to e2e/screenshots/phone-*.png (gitignored).
 */
const SHOTS = 'e2e/screenshots';
fs.mkdirSync(SHOTS, { recursive: true });

// Chromium with the device's viewport, user agent, touch and pixel ratio (the presets name WebKit, which is not installed)
const { defaultBrowserType: _a, ...iphone13 } = devices['iPhone 13'];
const android = { viewport: { width: 360, height: 740 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 13; Small Phone) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36' };
const PROFILES = [
  { name: 'iphone13', use: iphone13 },
  { name: 'android360', use: android },
] as const;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkaPj/HwAEOgJ4G5lPMgAAAABJRU5ErkJggg==', 'base64');

/** What every screen is allowed to break, and why. Anything else is a failure. */
const TARGET_EXCEPTIONS = [
  'map pins (Leaflet markers: the visible dot is small, the map itself is the target and pins are also listed in the sheet)',
  'Leaflet attribution links',
  'links inside a sentence (inline text, WCAG 2.5.8 inline exception)',
] as const;
void TARGET_EXCEPTIONS;

const HELPERS = `
window.__ph = (() => {
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] === undefined ? 1 : p[3]]; } const s = c.match(/color\\(srgb ([\\d.]+) ([\\d.]+) ([\\d.]+)(?: \\/ ([\\d.]+))?\\)/); if (s) return [s[1] * 255, s[2] * 255, s[3] * 255, s[4] === undefined ? 1 : +s[4]]; return [0, 0, 0, 0]; };
  const over = (t, b) => [t[0] * t[3] + b[0] * (1 - t[3]), t[1] * t[3] + b[1] * (1 - t[3]), t[2] * t[3] + b[2] * (1 - t[3]), 1];
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = (el) => { const layers = []; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } } let bg = parse(getComputedStyle(document.body).backgroundColor); if (bg[3] < 1) bg = [255, 255, 255, 1]; for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg); return bg; };
  const opacity = (el) => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
  const contrastOf = (el) => { const bg = bgOf(el); const fg = parse(getComputedStyle(el).color); fg[3] *= opacity(el); return +ratio(over(fg, bg), bg).toFixed(2); };
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width === 0 || r.height === 0) return false; const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') return false; for (let e = el; e; e = e.parentElement) { if (+getComputedStyle(e).opacity === 0 && !e.matches('.ict select')) return false; } return !el.closest('.sr-only, [hidden], .leaflet-tile-pane, .printdoc'); };
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight; };
  const audit = () => {
    const out = { overflow: [], small: [], fonts: [], inputs: [], contrast: [], exceptions: { pins: 0, attribution: 0, inline: 0 } };
    const de = document.documentElement;
    if (de.scrollWidth > innerWidth + 1 || document.body.scrollWidth > innerWidth + 1) out.overflow.push('page ' + de.scrollWidth + ' > ' + innerWidth);
    for (const el of document.querySelectorAll('#top, #panel, #board, #veil, #sheet, #pdetail, #more, .tmenu, #pickbar, #grab')) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right > innerWidth + 1 || r.left < -1) out.overflow.push((el.id || el.className) + ' ' + Math.round(r.left) + '..' + Math.round(r.right));
    }
    const sel = 'button, a[href], select, input:not([type=hidden]), textarea, [role=button], [role=menuitem], summary';
    for (const el of document.querySelectorAll(sel)) {
      if (!visible(el) || !inView(el)) continue;
      if (el.matches('.leaflet-marker-icon, .leaflet-marker-icon *')) { out.exceptions.pins++; continue; }
      if (el.closest('.leaflet-control-attribution')) { out.exceptions.attribution++; continue; }
      const r = el.getBoundingClientRect();
      const small = Math.min(r.width, r.height) < 43.5;
      if (!small) continue;
      const cs = getComputedStyle(el);
      const host = el.closest('p, .note, .mute, .dnote, .ps, li, label, .lbl');
      const inline = (el.tagName === 'A' || el.classList.contains('link')) && (cs.display === 'inline' || cs.display === 'inline-block') && host && (host.textContent || '').trim().length > (el.textContent || '').trim().length + 3;
      if (inline) { out.exceptions.inline++; continue; }
      out.small.push((el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(' ').join('.') + ' "' + (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30) + '" ' + Math.round(r.width) + 'x' + Math.round(r.height)));
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = (n.nodeValue || '').trim(); if (!t) continue;
      const el = n.parentElement; if (!el || seen.has(el) || !visible(el) || !inView(el)) continue;
      if (el.closest('.leaflet-marker-icon, .leaflet-control-attribution, .leaflet-control-zoom, .pin, .cluster, script, style')) continue;
      seen.add(el);
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs === 0) continue; // text that is only there for screen readers (the Back button's label is drawn by CSS)
      if (fs < 11.95) out.fonts.push(el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(' ').join('.') + ' ' + fs + 'px "' + t.slice(0, 24) + '"');
      if (!el.closest('select, option') && !el.closest('[disabled], [aria-disabled=true]') && !el.closest('.bc.pic, .hbd') && !el.closest('.pop .acts a')) {
        const c = contrastOf(el);
        const cs2 = getComputedStyle(el);
        const large = fs >= 24 || (fs >= 18.66 && +cs2.fontWeight >= 700);
        if (c < (large ? 3 : 4.5)) out.contrast.push(c + ' ' + el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(' ').join('.') + ' "' + t.slice(0, 24) + '"');
      }
    }
    for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea')) {
      if (!visible(el) || el.closest('.leaflet-container')) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 15.95) out.inputs.push(el.tagName.toLowerCase() + ' ' + fs + 'px ' + (el.getAttribute('aria-label') || ''));
    }
    return out;
  };
  return { audit };
})();
`;

declare global {
  interface Window {
    __ph: { audit(): { overflow: string[]; small: string[]; fonts: string[]; inputs: string[]; contrast: string[]; exceptions: Record<string, number> } };
  }
}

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

async function newPhone(browser: Browser, profile: (typeof PROFILES)[number], theme: 'light' | 'dark'): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({ ...profile.use, acceptDownloads: true });
  const page = await ctx.newPage();
  await page.addInitScript(HELPERS);
  await page.addInitScript((t) => localStorage.setItem('detour:theme', t), theme);
  // nothing leaves the machine: tiles are blank images, every other third-party request is refused (Discover is mocked)
  // (routes registered later win: the catch-all first, then the specific answers)
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => (r.request().resourceType() === 'image' ? r.fulfill({ status: 200, contentType: 'image/png', body: PNG }) : r.fallback()));
  await mockDiscover(page);
  return { ctx, page };
}

const sheetStop = (page: Page): Promise<string | undefined> => page.evaluate(() => document.body.dataset.sheet);
const handle = (page: Page): Locator => page.getByTestId('sheet-handle');

/** Audit the current screen and take its screenshot. */
async function check(page: Page, screen: string, tag: string, opts: { allowSmall?: RegExp } = {}): Promise<void> {
  await page.waitForTimeout(450); // sheet / map transitions
  const a = await page.evaluate(() => window.__ph.audit());
  const small = opts.allowSmall ? a.small.filter((s) => !opts.allowSmall!.test(s)) : a.small;
  await page.screenshot({ path: `${SHOTS}/phone-${tag}-${screen}.png` });
  expect.soft(a.overflow, `${screen}: horizontal overflow`).toEqual([]);
  expect.soft(small, `${screen}: touch targets under 44 px`).toEqual([]);
  expect.soft(a.fonts, `${screen}: text under 12 px`).toEqual([]);
  expect.soft(a.inputs, `${screen}: inputs under 16 px`).toEqual([]);
  expect.soft(a.contrast, `${screen}: text contrast under 4.5`).toEqual([]);
}

/** A real touch drag with CDP events (Playwright's touchscreen can only tap). */
async function touchDrag(page: Page, cdp: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }, steps = 10): Promise<void> {
  const frame = (): Promise<unknown> => page.evaluate(() => new Promise((r) => requestAnimationFrame(r))); // one move per frame, like a finger
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  await frame();
  for (let i = 1; i <= steps; i++) {
    await frame();
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const center = async (loc: Locator): Promise<{ x: number; y: number }> => {
  const b = (await loc.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

for (const profile of PROFILES) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`phone ${profile.name} ${theme}`, () => {
      test.setTimeout(180_000);

      test('full flow: import, explore, discover, setup, plan, day, board, trip menu', async ({ browser }) => {
        const { ctx, page } = await newPhone(browser, profile, theme);
        const seen = await watchPage(page);
        const tag = `${profile.name}-${theme}`;
        const cdp = await ctx.newCDPSession(page);
        const tap = (loc: Locator): Promise<void> => loc.tap();

        // ── Import: stacked hero, the drop zone is a file chooser
        await page.goto(QUIET);
        await expect(page.locator('#dz')).toBeVisible();
        expect(await page.evaluate(() => document.body.dataset.theme)).toBe(theme);
        await check(page, 'import', tag);
        const hero = (await page.locator('.imp h1').boundingBox())!;
        const drop = (await page.locator('#dz').boundingBox())!;
        expect(drop.y, 'drop zone below the headline (stacked)').toBeGreaterThan(hero.y + hero.height - 1);
        const chooser = page.waitForEvent('filechooser');
        await tap(page.locator('#dz'));
        await (await chooser).setFiles(synthTrip(14));

        // ── Explore: sheet + map; countries -> chips -> list
        await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
        await expect(page.locator('#panel h1')).toContainText('places across');
        await expect(page.locator('body')).toHaveAttribute('data-sheet-on', '');
        expect(await sheetStop(page)).toBe('half');
        const mapBox = (await page.locator('#map').boundingBox())!;
        const vh = page.viewportSize()!.height;
        expect(mapBox.height, 'map takes the top 38-45% of the screen').toBeGreaterThan(vh * 0.38);
        expect(mapBox.height).toBeLessThan(vh * 0.5);
        await tap(page.locator('.crow').first());
        await expect(page.locator('.crow.on')).toHaveCount(1);
        await expect(page.locator('.prow').first()).toBeVisible();
        await check(page, 'explore', tag);

        // tapping a place: the map flies, the details are a card on top of the sheet that nothing covers
        await tap(page.locator('.prow').first());
        const detail = page.locator('#pdetail');
        await expect(detail).toBeVisible();
        await expect(detail.locator('h3')).toBeVisible();
        expect(await sheetStop(page)).toBe('peek');
        await expect(page.locator('.leaflet-popup')).toHaveCount(0);
        await page.waitForTimeout(900);
        const d = (await detail.boundingBox())!;
        const sheetTop = (await page.locator('#panel').boundingBox())!.y;
        expect(d.y).toBeGreaterThanOrEqual(0);
        expect(d.y + d.height, 'the card sits above the sheet').toBeLessThanOrEqual(sheetTop);
        expect(d.x).toBeGreaterThanOrEqual(0);
        expect(d.x + d.width).toBeLessThanOrEqual(page.viewportSize()!.width);
        for (const [fx, fy] of [[0.5, 0.5], [0.1, 0.1], [0.9, 0.1], [0.1, 0.9], [0.9, 0.9]] as const) {
          const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('#pdetail') !== null, [d.x + d.width * fx, d.y + d.height * fy] as const);
          expect(hit, `card not covered at ${fx},${fy}`).toBe(true);
        }
        // the pin the card is about is in the part of the map nobody covers
        const pinOk = await page.evaluate((top) => [...document.querySelectorAll('.leaflet-marker-icon')].some((m) => { const r = m.getBoundingClientRect(); return r.top > 60 && r.bottom < top; }), d.y);
        expect(pinOk, 'a pin is visible above the card').toBe(true);
        await check(page, 'explore-detail', tag);
        await tap(detail.getByRole('button', { name: 'Close details' }));
        await expect(detail).toHaveCount(0);
        expect(await sheetStop(page)).toBe('half');

        // ── step switcher: next = Discover (filters collapsed behind a button), then Setup
        await expect(page.getByTestId('step-current')).toContainText('Explore');
        await tap(page.getByRole('button', { name: /^Next step/ }));
        await expect(page.locator('#panel h1')).toHaveText('Find more to add');
        await expect(page.getByTestId('step-current')).toContainText('Discover');
        await expect(page.locator('#dfilters')).toBeHidden();
        await expect(page.locator('#dres .rc:not(.sk)').first()).toBeVisible({ timeout: 20_000 });
        await check(page, 'discover', tag);
        await tap(page.getByRole('button', { name: /^Filters/ }));
        await expect(page.locator('#dfilters')).toBeVisible();
        await handle(page).tap(); // half -> full: the filters are easier to read
        await check(page, 'discover-filters', tag);
        await tap(page.getByRole('button', { name: /^Filters/ }));
        // the detail sheet is a full screen with a back button
        await page.locator('#dres .rc:not(.sk) .pn').first().tap();
        await expect(page.getByRole('dialog')).toBeVisible();
        const sh = (await page.locator('#sheet').boundingBox())!;
        expect(sh.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 1);
        expect(sh.height).toBeGreaterThanOrEqual(page.viewportSize()!.height - 1);
        await check(page, 'discover-sheet', tag);
        await tap(page.locator('#sheet .x'));
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await tap(page.getByRole('button', { name: /^Next step/ }));
        await expect(page.locator('#panel h1')).toHaveText('Shape the trip');

        // ── Setup: steppers and sliders are touch-friendly; a stay is moved with the sheet out of the way
        await tap(page.getByRole('button', { name: 'More days' }));
        await expect(page.getByTestId('days')).toHaveText('4');
        await check(page, 'setup', tag);
        const moveStay = page.getByRole('button', { name: /^Move/ }).first();
        await moveStay.scrollIntoViewIfNeeded();
        await tap(moveStay);
        expect(await sheetStop(page), 'pick mode: sheet at peek so the map is tappable').toBe('peek');
        await expect(page.locator('#pickbar')).toBeVisible();
        await check(page, 'setup-pick', tag);
        await tap(page.locator('#pickbar').getByRole('button', { name: 'Cancel' }));
        await expect(page.locator('#pickbar')).toBeHidden();
        expect(await sheetStop(page)).toBe('half');

        // ── Plan overview: day cards full width; "Move to…" visible without hover
        await tap(page.getByRole('button', { name: /^Next step/ }));
        await expect(page.getByTestId('plan-day').first()).toBeVisible();
        expect(await page.getByTestId('plan-day')).toHaveCount(4);
        const card = (await page.getByTestId('plan-day').first().boundingBox())!;
        expect(card.width).toBeGreaterThan(page.viewportSize()!.width - 40);
        const mv = page.getByTestId('stop-row').first().getByRole('combobox');
        await expect(mv).toBeVisible();
        expect((await mv.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        await check(page, 'plan', tag);

        // ── Day detail: controls always visible; "Open day in Google Maps" is the prominent action
        await tap(page.getByTestId('plan-day').first().locator('.dh'));
        await expect(page.getByTestId('stop').first()).toBeVisible();
        const link = page.getByTestId('day-maps-links').first().getByRole('link').first();
        await expect(link).toBeVisible();
        const lb = (await link.boundingBox())!;
        expect(lb.height).toBeGreaterThanOrEqual(48);
        expect(lb.width).toBeGreaterThan(page.viewportSize()!.width * 0.6);
        await handle(page).tap(); // half -> full
        expect(await sheetStop(page)).toBe('full');
        const names0 = await page.getByTestId('stop').locator('.pn').allInnerTexts();
        await tap(page.getByTestId('stop').first().getByRole('button', { name: /^Move .* down$/ }));
        await expect.poll(() => page.getByTestId('stop').locator('.pn').allInnerTexts().then((a) => a[1])).toBe(names0[0]);
        await expect(page.getByTestId('undo-toast')).toBeVisible();
        const dwell0 = await page.getByTestId('dwell').first().innerText();
        await tap(page.getByTestId('stop').first().getByRole('button', { name: /Extend the stay/ }));
        await expect.poll(() => page.getByTestId('dwell').first().innerText()).not.toBe(dwell0);
        await check(page, 'day', tag, { allowSmall: /^$/ });
        await tap(page.getByTestId('undo'));
        await tap(page.getByTestId('undo'));
        await expect.poll(() => page.getByTestId('stop').locator('.pn').allInnerTexts().then((a) => a.join('|'))).toBe(names0.join('|'));

        // ── sheet stops: button cycles, a touch drag moves it and snaps
        await handle(page).tap();
        expect(await sheetStop(page)).toBe('peek');
        await handle(page).tap();
        expect(await sheetStop(page)).toBe('half');
        let hc = await center(handle(page));
        await touchDrag(page, cdp, hc, { x: hc.x, y: hc.y - 380 });
        await expect.poll(() => sheetStop(page)).toBe('full');
        hc = await center(handle(page));
        await touchDrag(page, cdp, hc, { x: hc.x, y: hc.y + 600 });
        await expect.poll(() => sheetStop(page)).toBe('peek');
        await check(page, 'sheet-peek', tag);
        await handle(page).focus();
        await page.keyboard.press('ArrowUp');
        expect(await sheetStop(page)).toBe('half');
        const scrollLocked = await page.evaluate(() => getComputedStyle(document.body).overflow);
        expect(scrollLocked).toBe('hidden');

        // ── Board: one day per screen, snap + dots, no native drag on touch
        await tap(page.getByRole('button', { name: 'Back to overview' }).or(page.locator('.tabs .tab', { hasText: 'Overview' })));
        await tap(page.locator('.tabs .tab', { hasText: /^Board/ }));
        await expect(page.locator('#board')).toBeVisible();
        await expect(page.getByTestId('board-col').first()).toBeVisible();
        expect(await page.locator('.bc').first().getAttribute('draggable')).toBe('false');
        await expect(page.getByTestId('board-dots').getByRole('button', { name: 'Day 1' })).toHaveAttribute('aria-current', 'true');
        const c0 = (await page.getByTestId('board-col').first().boundingBox())!;
        expect(c0.width).toBeGreaterThanOrEqual(page.viewportSize()!.width - 2);
        await check(page, 'board', tag);
        const cols = page.getByTestId('board-cols');
        const cb = (await cols.boundingBox())!;
        await touchDrag(page, cdp, { x: cb.x + cb.width - 30, y: cb.y + cb.height / 2 }, { x: cb.x + 30, y: cb.y + cb.height / 2 }, 14);
        await expect(page.getByTestId('board-dots').getByRole('button', { name: 'Day 2' })).toHaveAttribute('aria-current', 'true');
        await expect.poll(async () => Math.abs((await page.getByTestId('board-col').nth(1).boundingBox())!.x)).toBeLessThan(3); // snapped
        // move a card of day 2 to Later with its (always visible) select
        const card2 = page.getByTestId('board-col').nth(1).locator('.bc').first();
        const nm = (await card2.locator('.pn').innerText()).replace(/^★ /, '');
        await card2.getByRole('combobox', { name: new RegExp(`^Move .* to$`) }).selectOption({ label: 'Later' });
        await tap(page.getByTestId('board-dots').getByRole('button', { name: /^Later/ }));
        await expect(page.getByTestId('board-later').locator('.bc .pn').filter({ hasText: nm })).toBeVisible();
        await check(page, 'board-later', tag);
        await tap(page.getByRole('button', { name: 'Close board' }));

        // ── overflow menu: Trip menu export, pins, theme
        await tap(page.getByRole('button', { name: 'More' }));
        await expect(page.locator('#more')).toBeVisible();
        await check(page, 'more', tag);
        await tap(page.locator('#more').getByRole('button', { name: 'Trip ▾' }));
        await expect(page.getByRole('menu')).toBeVisible();
        await check(page, 'trip-menu', tag);
        const download = page.waitForEvent('download');
        await tap(page.getByRole('menuitem', { name: 'Save trip to file' }));
        const dl = await download;
        expect(dl.suggestedFilename()).toMatch(/\.json$/);

        expect(await cspViolations(page, seen)).toEqual([]);
        await ctx.close();
      });

      test('landscape sanity (844 x 390): nothing overflows', async ({ browser }) => {
        const { ctx, page } = await newPhone(browser, { name: 'landscape', use: { ...iphone13, viewport: { width: 844, height: 390 } } } as (typeof PROFILES)[number], theme);
        await page.goto(QUIET);
        await expect(page.locator('#dz')).toBeVisible();
        await page.locator('#file').setInputFiles(synthTrip(14));
        await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
        await page.locator('.crow').first().tap();
        const a = await page.evaluate(() => window.__ph.audit());
        expect(a.overflow).toEqual([]);
        await page.screenshot({ path: `${SHOTS}/phone-landscape-${theme}-explore.png` });
        await ctx.close();
      });
    });
  }
}
