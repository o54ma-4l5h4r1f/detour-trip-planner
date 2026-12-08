/**
 * Popularity 0..100 from the number of Wikimedia sitelinks (how many language editions have an article), a
 * well-known notability proxy. It is NOT a rating. Log scale, piecewise so the useful middle is spread out:
 *   3 links -> 15,  20 links -> 50  (15 + 35 * ln(links / 3) / ln(20 / 3))
 *   20 links -> 50, 100 links -> 90 (50 + 40 * ln(links / 20) / ln(5)), capped at 100
 * +5 when the item has an image (a place worth a photo is a place people visit). 1-2 links stay below 15.
 */
export function popularityFromSitelinks(links: number, hasImage = false): number {
  const l = Math.max(1, links);
  const p = l <= 20 ? 15 + (35 * Math.log(l / 3)) / Math.log(20 / 3) : 50 + (40 * Math.log(l / 20)) / Math.log(5);
  return Math.max(0, Math.min(100, Math.round(p + (hasImage ? 5 : 0))));
}
