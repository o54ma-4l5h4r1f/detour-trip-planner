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
