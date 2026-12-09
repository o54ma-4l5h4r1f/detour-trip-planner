import type { Category } from '@detour/shared';

/** Stroke paths (24x24 viewBox) taken from the design prototype. */
export const ICON_PATH: Record<Category, string> = {
  stay: 'M3 18V7M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5M7 11a1.5 1.5 0 1 0 .01 0',
  transport:
    'M7 4h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM5 11h14M9 14h.01M15 14h.01M8 17l-2 3M16 17l2 3',
  activity: 'M12 3l2.6 5.6 6 .8-4.4 4.2 1.1 6L12 16.8 6.7 19.6l1.1-6L3.4 9.4l6-.8z',
  cafe: 'M5 9h11v5a5 5 0 0 1-5 5h-1a5 5 0 0 1-5-5zM16 10h2a2 2 0 0 1 0 5h-2M8 3v3M12 3v3',
  food: 'M7 3v8M5 3v4a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 2-3 5-3 8h3zM17 11v10',
  shopping: 'M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2',
  water: 'M3 9c2-2 4-2 6 0s4 2 6 0 4-2 6 0M3 15c2-2 4-2 6 0s4 2 6 0 4-2 6 0',
  culture: 'M3 9l9-5 9 5zM5 9v9M10 9v9M14 9v9M19 9v9M3 20h18',
  viewpoint: 'M3 19l6-10 4 6 2-3 6 7zM17 6a1.5 1.5 0 1 0 .01 0',
  nature: 'M12 3l6 9h-3l4 6H5l4-6H6zM12 18v3',
  other: 'M12 21s-6-5.5-6-10a6 6 0 0 1 12 0c0 4.5-6 10-6 10zM12 9.5a1.5 1.5 0 1 0 .01 0',
};

/** Own-property lookup: an unknown (or hostile, e.g. `__proto__`) category falls back to `other`. */
const pathOf = (cat: unknown): string =>
  typeof cat === 'string' && Object.prototype.hasOwnProperty.call(ICON_PATH, cat) ? ICON_PATH[cat as Category] : ICON_PATH.other;

/**
 * Inline SVG markup (for Leaflet divIcons). HTML-string sink: only the fixed path table and a number are
 * interpolated, whatever `cat` is at runtime.
 */
export function iconSvg(cat: Category, size: number): string {
  const n = Number.isFinite(size) ? Math.round(size) : 14;
  return `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${pathOf(cat)}"/></svg>`;
}
