import { createReverseGeocoder } from '@detour/providers';
import { Hono } from 'hono';
import type { Env } from '../env';
import { kvCache } from '../lib/cache';
import { parseIdPoints, queryNumber, readObject, reqArray, reqLat, reqLng } from '../lib/validate';

const UA = 'detour-trip-planner/0.1';
const geocoder = (env: Env) => createReverseGeocoder({ cache: kvCache(env.CACHE), userAgent: UA });

export const geocode = new Hono<{ Bindings: Env }>();

geocode.get('/geocode/reverse', async (c) => {
  const lat = reqLat(queryNumber(c.req.query('lat'), 'lat'));
  const lng = reqLng(queryNumber(c.req.query('lng'), 'lng'));
  return c.json(await geocoder(c.env).reverse(lat, lng));
});

geocode.post('/geocode/reverse-batch', async (c) => {
  const body = await readObject(c);
  const pts = parseIdPoints(reqArray(body.points, 'points', 1, 200), 'points');
  return c.json(await geocoder(c.env).reverseBatch(pts));
});
