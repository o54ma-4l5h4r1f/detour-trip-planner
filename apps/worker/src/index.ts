import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Env } from './env';
import { ProviderError } from '@detour/providers';
import { ApiError, errorBody } from './lib/errors';
import { fx } from './routes/fx';
import { geocode } from './routes/geocode';
import { places } from './routes/places';
import { routing } from './routes/routing';
import { share } from './routes/share';
import { weather } from './routes/weather';

export type { Env } from './env';

const app = new Hono<{ Bindings: Env }>();

// CORS: localhost dev origin and whatever ALLOWED_ORIGIN lists; same-origin requests send no CORS need.
app.use(
  '/api/*',
  cors({
    origin: (origin, c) => {
      const allowed = ['http://localhost:5173', ...((c.env as Env | undefined)?.ALLOWED_ORIGIN ?? '').split(',').map((s: string) => s.trim())];
      return allowed.includes(origin) ? origin : null;
    },
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    allowHeaders: ['Content-Type'],
    maxAge: 86400,
  }),
);

app.get('/api/health', (c) => c.json({ ok: true }));
app.route('/api', routing);
app.route('/api', geocode);
app.route('/api', weather);
app.route('/api', fx);
app.route('/api', share);
app.route('/api', places);

app.notFound((c) => c.json(errorBody('not_found', 'No such endpoint'), 404));

app.onError((err, c) => {
  if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
  if (err instanceof ProviderError) {
    return c.json(errorBody(err.code, err.message), err.status as ContentfulStatusCode);
  }
  console.error('unhandled', err instanceof Error ? err.name : 'error'); // never log request data
  return c.json(errorBody('internal_error', 'Unexpected server error'), 500);
});

export default app;
