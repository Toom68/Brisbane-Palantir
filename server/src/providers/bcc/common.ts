// Shared constants, types and helpers for the Brisbane City Council provider + harvester.
import fs from 'node:fs';
import zlib from 'node:zlib';
import type { LayerEntry } from '../../../../shared/types.ts';
import { fetchWithTimeout } from '../../lib/http.ts';
import { dataPath } from '../../lib/paths.ts';

export const ODS = 'https://data.brisbane.qld.gov.au/api/explore/v2.1';
export const ODS_SITE = 'https://data.brisbane.qld.gov.au/explore/dataset';
export const HUB_SITE = 'https://spatial-brisbane.opendata.arcgis.com';
export const HUB_SEARCH = `${HUB_SITE}/api/search/v1/collections/dataset/items`;

export const BCC_DIR = dataPath('bcc');
export const HUB_META_FILE = dataPath('bcc', 'hub-meta.json'); // incremental hub service metadata
export const STATE_FILE = dataPath('bcc', 'harvest-state.json'); // { demoted: { key: reason } }
export const GEO_NS = 'bcc-geo'; // DiskCache namespaces (data/cache/<ns>)
export const CATALOG_NS = 'bcc-catalog';

export const STATIC_MAX_FEATURES = 30000; // above this a geo layer is served as remote-geo (viewport queries)
export const STATIC_MAX_RAW_BYTES = 150e6; // abort a static download beyond this and fall back to remote-geo
export const STATIC_MAX_JSON_CHARS = 250e6; // cleaned GeoJSON larger than this (~30-40 MB gz) is demoted to remote-geo
export const GEO_BUDGET = 350 * 1024 * 1024; // DiskCache byte budget for static layers (LRU-evicted beyond)
export const REMOTE_CAP = 5000; // default max features per remote-geo response
export const REMOTE_CAP_MAX = 10000;
export const MIN_FREE_BYTES = 1.2e9; // harvester stops pre-warming when free disk < this
export const ARCHIVE_THEME = 'Archive — Superseded City Plan';

// Where the data of a layer actually comes from.
export interface HubRef {
  url: string; // .../FeatureServer
  layer: number;
  maxRecordCount: number;
  geometryType?: string; // esriGeometry*
}
export type Src =
  | { t: 'ods'; ds: string; geoField?: string; drop: string[]; hub?: HubRef; special?: 'latest-gauge' }
  | ({ t: 'hub'; table?: boolean } & HubRef);

export interface Item {
  e: LayerEntry;
  src: Src;
  key: string; // route key + file basename
}
export interface Manifest {
  built: string;
  items: Item[];
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ODS quota bookkeeping (5,000 calls/day/IP), per process, reset at UTC midnight.
const odsCalls = { day: '', n: 0 };
function countOds() {
  const d = new Date().toISOString().slice(0, 10);
  if (odsCalls.day !== d) Object.assign(odsCalls, { day: d, n: 0 });
  odsCalls.n++;
}
export const odsCallsToday = () => ({ ...odsCalls });

// Global upstream limiter (politeness): at most MAX_INFLIGHT concurrent upstream requests per process.
const MAX_INFLIGHT = 6;
let inflight = 0;
const waiters: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (inflight >= MAX_INFLIGHT) await new Promise<void>((r) => waiters.push(r));
  inflight++;
  try {
    return await fn();
  } finally {
    inflight--;
    waiters.shift()?.();
  }
}

// fetch with retry/backoff on 429/5xx/network errors. (Headers are awaited inside the limiter; bodies are read after.)
export async function getRes(url: string, timeoutMs = 60000, tries = 4): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      if (url.startsWith(ODS)) countOds();
      return await limited(() => fetchWithTimeout(url, { timeoutMs }));
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      const retryable = !/HTTP (4(?!29)\d\d)/.test(msg);
      if (!retryable || i >= tries - 1) throw err;
      await sleep(1000 * 2 ** i + Math.random() * 500);
    }
  }
}
export async function getJson<T = any>(url: string, timeoutMs?: number): Promise<T> {
  const j: any = await (await getRes(url, timeoutMs)).json();
  if (j && typeof j === 'object' && j.error && !j.type) throw new Error(`API error for ${url}: ${JSON.stringify(j.error).slice(0, 300)}`);
  return j as T;
}
// Read a response body as text but abort if it exceeds maxBytes (returns null).
export async function getTextCapped(url: string, maxBytes: number, timeoutMs = 300000): Promise<string | null> {
  const res = await getRes(url, timeoutMs, 3);
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const qs = (o: Record<string, string | number | boolean | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');

export async function pool<T>(items: T[], n: number, fn: (x: T, i: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    }),
  );
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function stripHtml(s: string | null | undefined, max = 400): string | undefined {
  if (!s) return undefined;
  let t = s
    .replace(/<(br|\/p|\/div|\/li)[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#?\w+);/g, (m, e) => ENT[e] ?? (e[0] === '#' ? String.fromCharCode(Number(e.slice(1))) : m))
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return undefined;
  if (t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
  return t;
}

export const normTitle = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const PALETTE = ['#e6194b', '#3cb44b', '#ffe119', '#4363d8', '#f58231', '#911eb4', '#46f0f0', '#f032e6', '#bcf60c', '#fabebe', '#008080', '#e6beff', '#9a6324', '#fffac8', '#800000', '#aaffc3', '#808000', '#ffd8b1', '#000075', '#808080'];
export function colorFor(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

export function minZoomFor(n: number | undefined): number {
  if (n === undefined) return 13;
  return n > 300000 ? 15 : n > 100000 ? 14 : n > 20000 ? 13 : n > 5000 ? 12 : 10;
}

// ---- GeoJSON cleaning: round coords to 6dp, drop consecutive dupes, drop listed/null props, drop null geometries.
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
function cleanCoords(c: any): any {
  if (!Array.isArray(c)) return c;
  if (typeof c[0] === 'number') return [r6(c[0]), r6(c[1])];
  const out = c.map(cleanCoords);
  if (Array.isArray(out[0]) && typeof out[0][0] === 'number') {
    const d = out.filter((p: number[], i: number) => i === 0 || p[0] !== out[i - 1][0] || p[1] !== out[i - 1][1]);
    if (d.length >= 4 || d.length === out.length) return d;
  }
  return out;
}
function cleanGeom(g: any): any {
  if (!g) return null;
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map(cleanGeom) };
  return { type: g.type, coordinates: cleanCoords(g.coordinates) };
}
const HUB_DROP = /^(shape__area|shape__length|shape_area|shape_length|shape\.starea\(\)|shape\.stlength\(\))$/i;
export function cleanFC(fc: any, drop: string[] = []): { type: 'FeatureCollection'; features: any[] } {
  const dropSet = new Set(drop);
  const features = (fc?.features ?? [])
    .filter((f: any) => f?.geometry)
    .map((f: any) => {
      const p: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(f.properties ?? {})) if (v !== null && v !== '' && !dropSet.has(k) && !HUB_DROP.test(k)) p[k] = v;
      const o: any = { type: 'Feature', geometry: cleanGeom(f.geometry), properties: p };
      if (f.id !== undefined) o.id = f.id;
      return o;
    });
  return { type: 'FeatureCollection', features };
}

export const gzip = (s: string | Buffer) => zlib.gzipSync(s, { level: 7 });

export function freeBytes(dir = BCC_DIR): number {
  try {
    const s = fs.statfsSync(fs.existsSync(dir) ? dir : dataPath());
    return s.bavail * s.bsize;
  } catch {
    return Infinity;
  }
}
