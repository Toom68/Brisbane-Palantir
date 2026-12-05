// Shared helpers for the "intel" provider: GeoJSON types, disk caches (150 MB total), small text/geo utilities.
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { FieldInfo, LayerEntry, RecordsResponse } from '../../../../shared/types.ts';
import { DiskCache } from '../../lib/diskcache.ts';
import { fetchWithTimeout } from '../../lib/http.ts';
import { dataPath } from '../../lib/paths.ts';

export type BBox = [number, number, number, number]; // w,s,e,n (EPSG:4326)
export type Geometry = { type: string; coordinates?: any; geometries?: Geometry[] } | null;
export type Props = Record<string, unknown>;
export interface Feature { type: 'Feature'; id?: string | number; geometry: Geometry; properties: Props }
export interface FC { type: 'FeatureCollection'; features: Feature[]; truncated?: boolean; [k: string]: unknown }

export const BRISBANE: BBox = [152.65, -27.8, 153.55, -27.0];
// Greater Brisbane + neighbouring councils (Moreton Bay, Logan, Ipswich, Redland, Gold Coast, Sunshine Coast fringe).
export const GREATER: BBox = [152.3, -28.25, 153.6, -26.4];
export const CAP = 5000;
export const UA = 'BrisbaneSentinel/1.0 (open-data intelligence console; intel provider)';
export const DAY = 24 * 3600 * 1000;

export interface RecQuery { limit: number; offset: number; q?: string }

// An entry in the intel catalog plus how to fetch its data. `geo` is called without bbox for static-geo layers
// (result persisted in the geo DiskCache) and with a bbox for remote-geo layers (memory TTL cache).
export interface IntelLayer {
  entry: LayerEntry;
  geo?: (bbox?: BBox) => Promise<FC>;
  records?: (q: RecQuery) => Promise<RecordsResponse>;
}

// ---- fetch helpers -------------------------------------------------------------------------------
export async function getJson<T = any>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const res = await fetchWithTimeout(url, { timeoutMs: 60000, ...init, headers: { 'user-agent': UA, ...(init.headers ?? {}) } });
  return (await res.json()) as T;
}
export async function getText(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<string> {
  const res = await fetchWithTimeout(url, { timeoutMs: 60000, ...init, headers: { 'user-agent': UA, ...(init.headers ?? {}) } });
  return res.text();
}
export async function getBuffer(url: string, init: RequestInit & { timeoutMs?: number; maxBytes?: number } = {}): Promise<Buffer> {
  const { maxBytes = 40 * 1024 * 1024, ...rest } = init;
  const res = await fetchWithTimeout(url, { timeoutMs: 120000, ...rest, headers: { 'user-agent': UA, ...(rest.headers ?? {}) } });
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > maxBytes) throw new Error(`payload too large (${len} bytes) for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error(`payload too large (${buf.length} bytes) for ${url}`);
  return buf;
}

export const qs = (o: Record<string, string | number | boolean | undefined | null>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

// Run async fn over items with limited concurrency; failures become undefined.
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx).catch(() => undefined);
      }
    }),
  );
  return out;
}

// Serialises calls (used for polite upstreams such as Overpass and Wikidata).
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.tail.then(fn, fn);
    this.tail = p.catch(() => {});
    return p;
  }
}

// ---- disk caches (total budget 150 MB) -----------------------------------------------------------
// Keys are "layer:<slug>" (static GeoJSON), "<module>:<name>" for manifests and intermediate payloads.
type Loader = (rest: string) => Promise<Buffer | string | object>;
const loaders = new Map<string, Loader>();
export const registerLoader = (prefix: string, fn: Loader) => loaders.set(prefix, fn);
const dispatch = (key: string) => {
  const i = key.indexOf(':');
  const fn = loaders.get(key.slice(0, i));
  if (!fn) return Promise.reject(new Error(`no loader for ${key}`));
  return fn(key.slice(i + 1));
};

export const geoCache = new DiskCache('intel-geo', dispatch, { maxBytes: 105 * 1024 * 1024 });
export const metaCache = new DiskCache('intel-meta', dispatch, { maxBytes: 15 * 1024 * 1024 });
export const tableCache = new DiskCache('intel-tables', dispatch, { maxBytes: 30 * 1024 * 1024 });

export async function cachedJson<T = any>(cache: DiskCache, key: string): Promise<T> {
  return JSON.parse(gunzipSync(await cache.getGz(key)).toString('utf8')) as T;
}

// Feature counts for static layers, remembered across restarts so the catalog can show them cheaply.
const COUNTS_FILE = dataPath('cache', 'intel-geo', 'counts.json');
const counts: Record<string, number> = (() => {
  try {
    return JSON.parse(fs.readFileSync(COUNTS_FILE, 'utf8'));
  } catch {
    return {};
  }
})();
let countsTimer: NodeJS.Timeout | undefined;
export function setCount(slug: string, n: number) {
  if (counts[slug] === n) return;
  counts[slug] = n;
  clearTimeout(countsTimer);
  countsTimer = setTimeout(() => {
    fs.promises.mkdir(dataPath('cache', 'intel-geo'), { recursive: true }).then(() => fs.promises.writeFile(COUNTS_FILE, JSON.stringify(counts))).catch(() => {});
  }, 2000);
}
export const getCount = (slug: string): number | undefined => counts[slug];

// ---- text / geo utilities -------------------------------------------------------------------------
export function stripHtml(s: unknown, max = 400): string {
  if (typeof s !== 'string' || !s) return '';
  const t = s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
}

export const slugify = (s: string, max = 60) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '') || 'x';

export function parseBbox(s: unknown): BBox | null {
  const b = String(s ?? '').split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x)) || b[0] >= b[2] || b[1] >= b[3]) return null;
  return b as BBox;
}

export const inBox = (lon: number, lat: number, [w, s, e, n]: BBox) => lon >= w && lon <= e && lat >= s && lat <= n;
export function geomTouches(g: Geometry, box: BBox): boolean {
  if (!g) return false;
  if (g.type === 'GeometryCollection') return (g.geometries ?? []).some((x) => geomTouches(x, box));
  // bbox-overlap test on the geometry's own extent
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c: any) => {
    if (typeof c?.[0] === 'number') {
      if (c[0] < w) w = c[0];
      if (c[0] > e) e = c[0];
      if (c[1] < s) s = c[1];
      if (c[1] > n) n = c[1];
    } else if (Array.isArray(c)) c.forEach(walk);
  };
  walk(g.coordinates);
  return !(w > box[2] || e < box[0] || s > box[3] || n < box[1]);
}

export const point = (lon: number, lat: number): Geometry => ({ type: 'Point', coordinates: [round6(lon), round6(lat)] });
export const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

export function geomKindOf(features: Feature[]): LayerEntry['geometry'] {
  const kinds = new Set<string>();
  for (const f of features.slice(0, 2000)) {
    const t = f.geometry?.type ?? '';
    kinds.add(/Point/.test(t) ? 'point' : /Line/.test(t) ? 'line' : /Polygon/.test(t) ? 'polygon' : t ? 'mixed' : 'none');
  }
  return kinds.size === 1 ? ([...kinds][0] as LayerEntry['geometry']) : kinds.size ? 'mixed' : 'none';
}

export function fieldsOf(rows: Props[], skip: string[] = []): FieldInfo[] {
  const seen = new Map<string, string>();
  for (const r of rows.slice(0, 300))
    for (const [k, v] of Object.entries(r)) if (v != null && v !== '' && !seen.has(k) && !skip.includes(k)) seen.set(k, typeof v);
  return [...seen].map(([name, type]) => ({ name, type }));
}

// Paged, filtered rows from an in-memory list.
export function pageRows(rows: Props[], q: RecQuery, fields?: FieldInfo[]): RecordsResponse {
  const needle = q.q?.toLowerCase();
  const hits = needle ? rows.filter((r) => Object.values(r).some((v) => v != null && String(v).toLowerCase().includes(needle))) : rows;
  return { total: hits.length, fields: fields ?? fieldsOf(rows), rows: hits.slice(q.offset, q.offset + q.limit) };
}

export const minZoomFor = (count?: number) => (count === undefined ? 13 : count > 100000 ? 15 : count > 30000 ? 14 : count > 10000 ? 13 : 12);

const PALETTE = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777', '#4f46e5', '#059669', '#b91c1c', '#7c3aed'];
export function colorFor(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

// Pick a human title for a feature from common name-like properties.
const TITLE_KEYS = /^(title|name|site_?name|facility_?name|feature_?name|park_?name|label|asset_?name|description|desc|location|street|address|suburb|locality|type)$/i;
const useful = (v: unknown) => v != null && v !== '' && typeof v !== 'object' && typeof v !== 'number' && !/^[\d\s.,:-]*$/.test(String(v)) && String(v).length < 200;
export function pickTitle(p: Props, displayField?: string, fallback = ''): string {
  if (displayField && useful(p[displayField])) return String(p[displayField]);
  for (const [k, v] of Object.entries(p)) if (TITLE_KEYS.test(k) && useful(v)) return String(v);
  for (const [k, v] of Object.entries(p)) if (/name|desc|label|type|class|categ/i.test(k) && useful(v)) return String(v);
  return fallback;
}

// Douglas–Peucker simplification of (Multi)Polygon / (Multi)LineString coordinates, tolerance in degrees.
function dp(pts: number[][], tol: number): number[][] {
  if (pts.length <= 4) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  const t2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [x1, y1] = pts[a], [x2, y2] = pts[b];
    const dx = x2 - x1, dy = y2 - y1;
    const len = dx * dx + dy * dy;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = pts[i];
      let t = len ? ((x - x1) * dx + (y - y1) * dy) / len : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = x - (x1 + t * dx), ey = y - (y1 + t * dy);
      const d = ex * ex + ey * ey;
      if (d > maxD) (maxD = d), (idx = i);
    }
    if (idx >= 0 && maxD > t2) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = pts.filter((_, i) => keep[i]);
  return out.length >= 4 ? out : pts;
}
export function simplifyGeom(g: any, tol: number, decimals = 5): any {
  if (!g) return g;
  const f = 10 ** decimals;
  const r = (c: number[]) => [Math.round(c[0] * f) / f, Math.round(c[1] * f) / f];
  const line = (l: number[][]) => dp(l, tol).map(r);
  switch (g.type) {
    case 'LineString':
      return { type: g.type, coordinates: line(g.coordinates) };
    case 'MultiLineString':
    case 'Polygon':
      return { type: g.type, coordinates: g.coordinates.map(line) };
    case 'MultiPolygon':
      return { type: g.type, coordinates: g.coordinates.map((p: number[][][]) => p.map(line)) };
    default:
      return g;
  }
}
