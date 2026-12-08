import { createFx } from '@detour/providers';
import { Hono } from 'hono';
import type { Env } from '../env';
import { kvCache } from '../lib/cache';

export const fx = new Hono<{ Bindings: Env }>();

fx.get('/fx', async (c) =>
  c.json(await createFx({ cache: kvCache(c.env.CACHE) }).rates(c.req.query('base') ?? 'USD')),
);
