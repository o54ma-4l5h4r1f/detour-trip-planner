import { OrsRouting } from '@detour/providers';
import { Hono } from 'hono';
import type { LatLngTuple, MatrixResponse } from '@detour/shared/src/api';
import type { Env } from '../env';
import { kvCache } from '../lib/cache';
import { ApiError, badRequest } from '../lib/errors';
import { parseIdPoints, readObject, reqArray, reqLat, reqLng } from '../lib/validate';

function ors(env: Env): OrsRouting {
  if (!env.ORS_API_KEY) {
    throw new ApiError(503, 'routing_unconfigured', 'Routing is not configured on this server');
  }
  return new OrsRouting({ apiKey: env.ORS_API_KEY, cache: kvCache(env.CACHE) });
}

/** Infinity is not valid JSON: unreachable cells travel as null. */
const enc = (g: number[][]): (number | null)[][] => g.map((r) => r.map((v) => (Number.isFinite(v) ? v : null)));

export const routing = new Hono<{ Bindings: Env }>();

routing.post('/matrix', async (c) => {
  const body = await readObject(c);
  const nodes = parseIdPoints(reqArray(body.nodes, 'nodes', 1, 60), 'nodes');
  const m = await ors(c.env).matrix(nodes);
  const res: MatrixResponse = {
    ids: m.ids,
    walkSec: enc(m.walkSec),
    driveSec: enc(m.driveSec),
    walkM: enc(m.walkM),
    driveM: enc(m.driveM),
  };
  return c.json(res);
});

routing.post('/route', async (c) => {
  const body = await readObject(c);
  if (body.mode !== 'walk' && body.mode !== 'drive') throw badRequest("mode must be 'walk' or 'drive'");
  const pts = reqArray(body.points, 'points', 2, 25).map((p, i): LatLngTuple => {
    if (!Array.isArray(p) || p.length !== 2) throw badRequest(`points[${i}] must be [lat, lng]`);
    return [reqLat(p[0], `points[${i}][0]`), reqLng(p[1], `points[${i}][1]`)];
  });
  return c.json(await ors(c.env).route(body.mode, pts));
});
