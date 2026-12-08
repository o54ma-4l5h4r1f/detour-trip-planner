import { Hono } from 'hono';
import type { ShareResponse } from '@detour/shared/src/api';
import type { Env } from '../env';
import { bump, DAY, HOUR } from '../lib/cache';
import { ApiError } from '../lib/errors';
import { randomId128, sha256Hex } from '@detour/providers';
import { readObject } from '../lib/validate';

export const SHARE_TTL = 90 * DAY;
export const MAX_SHARE_BYTES = 512 * 1024;
export const SHARES_PER_HOUR = 20;
/** 16 random bytes -> 22 base64url chars. */
export const SHARE_ID_RE = /^[A-Za-z0-9_-]{22}$/;

export const share = new Hono<{ Bindings: Env }>();

share.post('/share', async (c) => {
  const ip = c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For') ?? 'unknown';
  const bucket = Math.floor(Date.now() / (HOUR * 1000));
  const rlKey = `rl:share:${(await sha256Hex(ip)).slice(0, 32)}:${bucket}`;
  if ((await bump(c.env.SHARES, rlKey, HOUR * 2)) > SHARES_PER_HOUR) {
    throw new ApiError(429, 'rate_limited', 'Too many shared trips from this address; try again later');
  }

  const trip = await readObject(c, MAX_SHARE_BYTES);
  const id = randomId128();
  await c.env.SHARES.put(`share:${id}`, JSON.stringify(trip), { expirationTtl: SHARE_TTL });
  const res: ShareResponse = {
    id,
    expiresAt: new Date(Date.now() + SHARE_TTL * 1000).toISOString(),
  };
  return c.json(res, 201);
});

share.get('/share/:id', async (c) => {
  const id = c.req.param('id');
  if (!SHARE_ID_RE.test(id)) throw new ApiError(400, 'bad_id', 'Invalid share id');
  const raw = await c.env.SHARES.get(`share:${id}`);
  if (raw === null) throw new ApiError(404, 'not_found', 'Shared trip not found or expired');
  return new Response(raw, {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60' },
  });
});
