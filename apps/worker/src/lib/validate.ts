import type { Context } from 'hono';
import { ApiError, badRequest } from './errors';

export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const isLat = (v: unknown): v is number => isNum(v) && v >= -90 && v <= 90;
export const isLng = (v: unknown): v is number => isNum(v) && v >= -180 && v <= 180;

export async function readJson(c: Context, maxBytes = 256 * 1024): Promise<unknown> {
  const text = await c.req.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw new ApiError(413, 'too_large', `Body exceeds ${maxBytes} bytes`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest('Body must be valid JSON', 'invalid_json');
  }
}

export async function readObject(c: Context, maxBytes?: number): Promise<Obj> {
  const v = await readJson(c, maxBytes);
  if (!isObj(v)) throw badRequest('Body must be a JSON object');
  return v;
}

export function reqNumber(
  v: unknown,
  name: string,
  min = -Infinity,
  max = Infinity,
): number {
  if (!isNum(v) || v < min || v > max) throw badRequest(`${name} must be a number in [${min}, ${max}]`);
  return v;
}

export function optNumber(v: unknown, name: string, min?: number, max?: number): number | undefined {
  return v === undefined || v === null ? undefined : reqNumber(v, name, min, max);
}

export function reqLat(v: unknown, name = 'lat'): number {
  if (!isLat(v)) throw badRequest(`${name} must be a latitude in [-90, 90]`);
  return v;
}
export function reqLng(v: unknown, name = 'lng'): number {
  if (!isLng(v)) throw badRequest(`${name} must be a longitude in [-180, 180]`);
  return v;
}

export function reqString(v: unknown, name: string, maxLen = 200): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > maxLen) {
    throw badRequest(`${name} must be a non-empty string (max ${maxLen} chars)`);
  }
  return v;
}

export function reqArray(v: unknown, name: string, min: number, max: number): unknown[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) {
    throw badRequest(`${name} must be an array with ${min}..${max} items`);
  }
  return v;
}

/** Query-string number (strings are parsed). */
export function queryNumber(v: string | undefined, name: string): number {
  if (v === undefined || v.trim() === '') throw badRequest(`${name} is required`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw badRequest(`${name} must be a number`);
  return n;
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isValidDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export interface IdPoint {
  id: string;
  lat: number;
  lng: number;
}
export function parseIdPoints(raw: unknown[], name: string): IdPoint[] {
  const seen = new Set<string>();
  return raw.map((n, i) => {
    if (!isObj(n)) throw badRequest(`${name}[${i}] must be an object`);
    const id = reqString(n.id, `${name}[${i}].id`, 200);
    if (seen.has(id)) throw badRequest(`${name}[${i}].id is duplicated`);
    seen.add(id);
    return { id, lat: reqLat(n.lat, `${name}[${i}].lat`), lng: reqLng(n.lng, `${name}[${i}].lng`) };
  });
}
