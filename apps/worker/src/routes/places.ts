import { Hono } from 'hono';
import { CATEGORIES, type Category } from '@detour/shared';
import type {
  PlaceDetailsBatchResponse,
  PlaceDetailsResponse,
  PlacesNearbyResponse,
} from '@detour/shared/src/api';
import type { Env } from '../env';
import { badRequest } from '../lib/errors';
import {
  isObj,
  optNumber,
  readObject,
  reqArray,
  reqLat,
  reqLng,
} from '../lib/validate';
import { getProvider } from '../providers';
import type { NearbyQuery, PlaceRef } from '@detour/providers';

function optStr(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string' || v.length > 300) throw badRequest(`${name} must be a string (max 300 chars)`);
  return v;
}

export function parseRef(v: unknown, name = 'ref'): PlaceRef {
  if (!isObj(v)) throw badRequest(`${name} must be an object`);
  const ref: PlaceRef = {};
  const cid = optStr(v.cid, `${name}.cid`);
  const ftid = optStr(v.ftid, `${name}.ftid`);
  const placeId = optStr(v.placeId, `${name}.placeId`);
  const nm = optStr(v.name, `${name}.name`);
  if (cid) ref.cid = cid;
  if (ftid) ref.ftid = ftid;
  if (placeId) ref.placeId = placeId;
  if (nm) ref.name = nm;
  if ((v.lat === undefined) !== (v.lng === undefined)) throw badRequest(`${name}: lat and lng must be given together`);
  if (v.lat !== undefined) {
    ref.lat = reqLat(v.lat, `${name}.lat`);
    ref.lng = reqLng(v.lng, `${name}.lng`);
  }
  if (!ref.cid && !ref.ftid && !ref.placeId && !ref.name) {
    throw badRequest(`${name} needs at least one of cid, ftid, placeId, name`);
  }
  return ref;
}

export function parseNearby(b: Record<string, unknown>): NearbyQuery {
  const q: NearbyQuery = {
    lat: reqLat(b.lat),
    lng: reqLng(b.lng),
    radiusM: optNumber(b.radiusM, 'radiusM', 50, 50000) ?? (() => { throw badRequest('radiusM is required (50..50000)'); })(),
  };
  if (b.categories !== undefined) {
    const arr = reqArray(b.categories, 'categories', 0, CATEGORIES.length);
    for (const c of arr) {
      if (typeof c !== 'string' || !(CATEGORIES as readonly string[]).includes(c)) {
        throw badRequest(`categories must be among ${CATEGORIES.join(', ')}`);
      }
    }
    q.categories = arr as Category[];
  }
  const minRating = optNumber(b.minRating, 'minRating', 0, 5);
  const minRatings = optNumber(b.minRatings, 'minRatings', 0);
  const maxPrice = optNumber(b.maxPrice, 'maxPrice', 0, 4);
  const limit = optNumber(b.limit, 'limit', 1, 60);
  if (minRating !== undefined) q.minRating = minRating;
  if (minRatings !== undefined) q.minRatings = minRatings;
  if (maxPrice !== undefined) q.maxPrice = maxPrice;
  if (limit !== undefined) {
    if (!Number.isInteger(limit)) throw badRequest('limit must be an integer');
    q.limit = limit;
  }
  if (b.openAfter21 !== undefined) {
    if (typeof b.openAfter21 !== 'boolean') throw badRequest('openAfter21 must be a boolean');
    q.openAfter21 = b.openAfter21;
  }
  return q;
}

export const places = new Hono<{ Bindings: Env }>();

places.post('/places/details', async (c) => {
  const ref = parseRef(await readObject(c));
  const provider = getProvider(c.env);
  const res: PlaceDetailsResponse = { place: await provider.details(ref) };
  if (provider.mock) res.mock = true;
  return c.json(res);
});

places.post('/places/details-batch', async (c) => {
  const body = await readObject(c);
  const refs = reqArray(body.refs, 'refs', 1, 50).map((r, i) => parseRef(r, `refs[${i}]`));
  const provider = getProvider(c.env);
  const out: (Awaited<ReturnType<typeof provider.details>>)[] = new Array(refs.length).fill(null);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < refs.length) {
      const i = next++;
      out[i] = await provider.details(refs[i] as PlaceRef);
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, refs.length) }, worker));
  const res: PlaceDetailsBatchResponse = { places: out };
  if (provider.mock) res.mock = true;
  return c.json(res);
});

places.post('/places/nearby', async (c) => {
  const q = parseNearby(await readObject(c));
  const provider = getProvider(c.env);
  const res: PlacesNearbyResponse = { places: await provider.nearby(q) };
  if (provider.mock) res.mock = true;
  return c.json(res);
});

places.get('/photo/:ref', async (c) => {
  const ref = c.req.param('ref');
  if (!/^[A-Za-z0-9_.-]{1,400}$/.test(ref)) throw badRequest('Invalid photo reference');
  const wRaw = c.req.query('w');
  let w = 400;
  if (wRaw !== undefined) {
    w = Number(wRaw);
    if (!Number.isInteger(w) || w < 32 || w > 1600) throw badRequest('w must be an integer in 32..1600');
  }
  return getProvider(c.env).photo(ref, w);
});
