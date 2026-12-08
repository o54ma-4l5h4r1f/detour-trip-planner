import { createWeather, isValidDate, WEATHER_MAX_DAYS } from '@detour/providers';
import { Hono } from 'hono';
import type { WeatherResponse } from '@detour/shared/src/api';
import type { Env } from '../env';
import { kvCache } from '../lib/cache';
import { badRequest } from '../lib/errors';
import { queryNumber, reqLat, reqLng } from '../lib/validate';

export const weather = new Hono<{ Bindings: Env }>();

weather.get('/weather', async (c) => {
  const lat = reqLat(queryNumber(c.req.query('lat'), 'lat'));
  const lng = reqLng(queryNumber(c.req.query('lng'), 'lng'));
  const start = c.req.query('start') ?? '';
  if (!isValidDate(start)) throw badRequest('start must be a valid YYYY-MM-DD date');
  const days = queryNumber(c.req.query('days'), 'days');
  if (!Number.isInteger(days) || days < 1 || days > WEATHER_MAX_DAYS) {
    throw badRequest(`days must be an integer in 1..${WEATHER_MAX_DAYS}`);
  }
  const res: WeatherResponse = {
    days: await createWeather({ cache: kvCache(c.env.CACHE) }).days(lat, lng, start, days),
  };
  return c.json(res);
});
