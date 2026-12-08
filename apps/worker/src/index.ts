import { Hono } from 'hono';

export interface Env {
  CACHE: KVNamespace;
  SHARES: KVNamespace;
  PLACES_PROVIDER: string;
  ORS_API_KEY?: string;
  GOOGLE_PLACES_KEY?: string;
}

const app = new Hono<{ Bindings: Env }>();

app.get('/api/health', (c) => c.json({ ok: true }));

export default app;
