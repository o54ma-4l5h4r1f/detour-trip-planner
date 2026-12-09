import { expect, type Page } from '@playwright/test';
import path from 'node:path';

export const FIXTURE = path.resolve(process.cwd(), 'fixtures/Saved Places.json');

interface Feat {
  name: string;
  address: string;
  cc: string;
  lng: number;
  lat: number;
}

/** Synthetic Takeout file (invented names only). */
export function syntheticTakeout(features: Feat[]): { name: string; mimeType: string; buffer: Buffer } {
  const json = {
    type: 'FeatureCollection',
    features: features.map((f, i) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [f.lng, f.lat] },
      properties: {
        date: '2025-01-01T00:00:00Z',
        google_maps_url: `http://maps.google.com/?cid=${1000 + i}`,
        location: { name: f.name, address: f.address, country_code: f.cc },
      },
    })),
  };
  return { name: 'Saved Places.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(json)) };
}

export const SYNTH = syntheticTakeout([
  { name: 'مقهى الاختبار', address: 'شارع الاختبار، عمان، الأردن', cc: 'JO', lng: 35.93, lat: 31.95 },
  { name: 'Çiçek Test Lokantası Restaurant', address: 'Test Sk., 34110 Fatih/İstanbul, Türkiye', cc: 'TR', lng: 28.97, lat: 41.01 },
  { name: 'Sample Museum', address: 'Road 1, 34110 Fatih/İstanbul, Türkiye', cc: 'TR', lng: 28.98, lat: 41.02 },
]);

export async function upload(page: Page, file: string | { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles(file);
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
}

/** The app URL for specs that need a quiet network: background enrichment off (remembered for the session). */
export const QUIET = './?enrich=off';

/** A share link (or any app URL) with enrichment switched off, keeping its fragment. */
export function quietUrl(url: string): string {
  const [base = '', hash] = url.split('#');
  const q = base.includes('?') ? `${base}&enrich=off` : `${base}?enrich=off`;
  return hash === undefined ? q : `${q}#${hash}`;
}

/** n invented places around Istanbul (country TR), a few km apart: enough for a 3-day plan. */
export function synthTrip(n = 14): { name: string; mimeType: string; buffer: Buffer } {
  return syntheticTakeout(
    Array.from({ length: n }, (_, i) => ({
      name: `Testplace ${String.fromCharCode(65 + (i % 26))}${i}`,
      address: `Test Sk. ${i + 1}, 34110 Fatih/İstanbul, Türkiye`,
      cc: 'TR',
      lng: 28.95 + (i % 5) * 0.012,
      lat: 41.0 + Math.floor(i / 5) * 0.011 + (i % 2) * 0.004,
    })),
  );
}

/** Import `file`, select the (only) country, and walk to the Plan step. */
export async function openSynthPlan(page: Page, n = 14, step: 'setup' | 'plan' = 'plan'): Promise<void> {
  await page.goto(QUIET);
  await page.locator('#file').setInputFiles(synthTrip(n));
  await expect(page.locator('#panel .card')).toBeVisible({ timeout: 20_000 });
  await page.locator('.crow').first().click();
  await expect(page.locator('.crow.on')).toHaveCount(1);
  await page.locator('.steps button', { hasText: 'Trip setup' }).click();
  await expect(page.locator('#panel h1')).toHaveText('Shape the trip');
  if (step === 'plan') {
    await page.locator('.steps button', { hasText: 'Plan' }).click();
    await expect(page.getByTestId('plan-day').first()).toBeVisible();
  }
}

/**
 * Deterministic network for specs that act on the plan while it is on screen: every third-party request (road routing,
 * weather, exchange rates, map tiles) fails at once, so no background re-time or re-plan can arrive mid-test. The app
 * falls back to its own estimates, exactly as it does offline.
 */
export async function isolateNetwork(page: Page): Promise<void> {
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
}
