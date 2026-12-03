// In-process data access for the fusion layer: other providers' HTTP routes via Fastify inject() (no network hop),
// with TTL caching + per-source health tracking (feeding 'system' events).
import { gunzipSync } from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { TtlCache } from '../../lib/http.ts';

let app: FastifyInstance | null = null;
export const setApp = (a: FastifyInstance) => (app = a);
export const hasApp = () => !!app;

export interface Health { ok: boolean; since: number; error?: string; lastOk?: number }
export const health = new Map<string, Health>();
type HealthListener = (name: string, h: Health, prev?: Health) => void;
const listeners: HealthListener[] = [];
export const onHealth = (fn: HealthListener) => listeners.push(fn);
function mark(name: string, ok: boolean, error?: string) {
  const prev = health.get(name);
  const now = Date.now();
  if (prev && prev.ok === ok) {
    if (ok) prev.lastOk = now;
    else prev.error = error;
    return;
  }
  const h: Health = { ok, since: now, error, lastOk: ok ? now : prev?.lastOk };
  health.set(name, h);
  for (const l of listeners) l(name, h, prev ? { ...prev } : undefined);
}

// GET a route in-process and parse its JSON body (handles providers that always send gzip).
export async function injectJson<T = any>(url: string, timeoutMs = 60000): Promise<T> {
  if (!app) throw new Error('fusion not wired yet');
  const res = await Promise.race([
    app.inject({ method: 'GET', url, headers: { 'accept-encoding': 'identity' } }),
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timeout ${url}`)), timeoutMs).unref()),
  ]);
  if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode} for ${url}: ${res.body.slice(0, 120)}`);
  const raw = res.rawPayload;
  const gz = /gzip/.test(String(res.headers['content-encoding'] ?? '')) || (raw[0] === 0x1f && raw[1] === 0x8b);
  return JSON.parse((gz ? gunzipSync(raw) : raw).toString('utf8')) as T;
}

// Cached fetch of a route, recorded under a health name. Never throws when `fallback` is given.
const caches = new Map<number, TtlCache<any>>();
export async function cached<T = any>(name: string, url: string, ttlMs: number, fallback?: T, timeoutMs?: number): Promise<T> {
  let c = caches.get(ttlMs);
  if (!c) caches.set(ttlMs, (c = new TtlCache<any>(ttlMs, 200)));
  try {
    const v = await c.get(url, () => injectJson<T>(url, timeoutMs));
    mark(name, true);
    return v;
  } catch (err) {
    mark(name, false, String((err as Error)?.message ?? err).slice(0, 200));
    if (fallback !== undefined) return fallback;
    throw err;
  }
}

// Features of a GeoJSON route; [] (and a health failure) when the upstream is down.
export interface Feature { type: 'Feature'; id?: string | number; geometry: any; properties: Record<string, any> }
export const features = async (name: string, url: string, ttlMs: number, timeoutMs?: number): Promise<Feature[]> => {
  const fc = await cached<{ features?: Feature[]; error?: string }>(name, url, ttlMs, { features: [] }, timeoutMs);
  if (fc?.error && !fc.features?.length) mark(name, false, fc.error);
  return fc?.features ?? [];
};

// Uncached fetch (big one-off payloads: gazetteer layers, catalog, generic feature lookups) — keeps memory bounded,
// since TtlCache retains stale values indefinitely as a fallback.
export async function fetchOnce<T = any>(name: string, url: string, fallback: T, timeoutMs?: number): Promise<T> {
  try {
    const v = await injectJson<T>(url, timeoutMs);
    mark(name, true);
    return v;
  } catch (err) {
    mark(name, false, String((err as Error)?.message ?? err).slice(0, 200));
    return fallback;
  }
}
export const featuresOnce = async (name: string, url: string, timeoutMs?: number): Promise<Feature[]> => {
  const fc = await fetchOnce<{ features?: Feature[]; error?: string }>(name, url, { features: [] }, timeoutMs);
  if (fc?.error && !fc.features?.length) mark(name, false, fc.error);
  return fc?.features ?? [];
};

// Direct ArcGIS FeatureServer query (BCC City Plan overlays: no quota, CORS *), cached. POST: polygon geometries
// easily exceed the ~2 KB URL limit of the ArcGIS front end (GET → 404).
const agsCache = new TtlCache<any>(30 * 60_000, 400);
export async function arcgis(url: string, params: Record<string, string | number>): Promise<any> {
  const body = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  return agsCache.get(`${url}?${body}`, async () => {
    const res = await fetch(`${url}/query`, {
      method: 'POST', body, signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Mozilla/5.0 (BrisbanePalantir/1.0; fusion)' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    if (j.error) throw new Error(j.error.message ?? 'arcgis error');
    return j;
  });
}
