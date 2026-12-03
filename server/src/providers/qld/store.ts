// QLD storage (API-first, then hybrid): two DiskCaches refreshed daily by the global scheduler in lib/diskcache.ts.
//   qld-catalog / "catalog"  -> server-side catalog incl. upstream recipes; rebuilt incrementally (build/index.ts)
//   qld-geo     / <slug>     -> static-geo layers (whole-Brisbane GeoJSON), lazily fetched, LRU within GEO_BUDGET
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { LayerEntry } from '../../../../shared/types.ts';
import { DiskCache } from '../../lib/diskcache.ts';
import { dataPath } from '../../lib/paths.ts';
import { buildCatalog } from './build/index.ts';
import { minZoomFor } from './build/lib.ts';
import { fetchStatic } from './fetchers.ts';
import type { QldCatalog, QldLayer, Stage } from './types.ts';

export const GEO_NS = 'qld-geo';
export const CATALOG_NS = 'qld-catalog';
const GEO_BUDGET = 250 * 1024 * 1024;
const MAX_JSON = 80e6; // ~10 MB gzipped: larger static layers are demoted to remote-geo
const QLD_DIR = dataPath('qld');
const STATE_FILE = path.join(QLD_DIR, 'state.json');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const readJson = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(v));
  fs.renameSync(`${f}.tmp`, f);
};

// ---- one-off migration of the harvested layout (data/qld/geo/*.geojson.gz, data/qld/catalog.json, stages/)
// into DiskCache's layout, preserving fetch timestamps. Runs before the caches load.
function migrateLegacy() {
  const adopt = (ns: string, files: { key: string; src: string; gz: boolean }[]) => {
    if (!files.length) return;
    const dir = dataPath('cache', ns);
    fs.mkdirSync(dir, { recursive: true });
    const idx = readJson<Record<string, unknown>>(path.join(dir, 'index.json'), {});
    for (const f of files) {
      const dst = path.join(dir, encodeURIComponent(f.key).slice(0, 200) + '.gz');
      const t = fs.statSync(f.src).mtimeMs;
      if (f.gz) fs.renameSync(f.src, dst);
      else fs.writeFileSync(dst, zlib.gzipSync(fs.readFileSync(f.src))), fs.rmSync(f.src);
      idx[f.key] = { bytes: fs.statSync(dst).size, fetchedAt: t, accessedAt: t };
    }
    writeJson(path.join(dir, 'index.json'), idx);
  };
  try {
    const geoDir = path.join(QLD_DIR, 'geo');
    if (fs.existsSync(geoDir)) {
      const files = fs.readdirSync(geoDir).filter((f) => f.endsWith('.geojson.gz'));
      adopt(GEO_NS, files.map((f) => ({ key: f.replace(/\.geojson\.gz$/, ''), src: path.join(geoDir, f), gz: true })));
      fs.rmSync(geoDir, { recursive: true, force: true });
    }
    const cat = path.join(QLD_DIR, 'catalog.json');
    if (fs.existsSync(cat)) adopt(CATALOG_NS, [{ key: 'catalog', src: cat, gz: false }]);
    fs.rmSync(path.join(QLD_DIR, 'stages'), { recursive: true, force: true });
  } catch (err) {
    console.error('qld: legacy migration failed', err);
  }
}
migrateLegacy();

// ---- catalog state
let layers = new Map<string, QldLayer>(); // slug -> layer
let entries: LayerEntry[] = [];
let current: QldCatalog = { generated: '', layers: [] };
export const getLayer = (slug: string) => layers.get(slug);
export const getEntries = () => entries;
export const getCatalog = () => current;

// Learned per-layer facts (persisted): demotions of too-big static layers, feature counts from actual fetches.
const state = readJson<{ demoted: Record<string, string>; counts: Record<string, number> }>(STATE_FILE, { demoted: {}, counts: {} });
let stateTimer: NodeJS.Timeout | undefined;
const saveState = () => {
  clearTimeout(stateTimer);
  stateTimer = setTimeout(() => writeJson(STATE_FILE, state), 2000);
};

function apply(l: QldLayer): QldLayer {
  const slug = l.id.slice(4);
  if (l.kind === 'static-geo' && state.demoted[slug] && l._geo && (l._geo.type === 'arcgis' || l._geo.type === 'ckan-sql'))
    return { ...l, kind: 'remote-geo', dataUrl: `/api/qld/bbox/${slug}`, minZoom: Math.max(12, minZoomFor(l.featureCount ?? 5000)) };
  if (l.kind === 'static-geo' && state.counts[slug] !== undefined) return { ...l, featureCount: state.counts[slug] };
  return l;
}

export function setCatalog(c: QldCatalog) {
  current = c;
  const ls = c.layers.map(apply);
  layers = new Map(ls.map((l) => [l.id.slice(4), l]));
  entries = ls.map(({ _geo, _rec, _stage, ...pub }) => pub);
}

// ---- upstream gates: ArcGIS/CKAN loads <= 3 at once spaced 200 ms; Overpass strictly serial, spaced 5 s.
function makeGate(max: number, spacingMs: number) {
  let active = 0;
  let last = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    while (active >= max) await new Promise<void>((r) => queue.push(r));
    active++;
    const wait = last + spacingMs - Date.now();
    last = Math.max(Date.now(), last + spacingMs);
    if (wait > 0) await sleep(wait);
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}
const apiGate = makeGate(3, 200);
const osmGate = makeGate(1, 5000);

export class TooBig extends Error {}

export const geoCache = new DiskCache(
  GEO_NS,
  async (slug) => {
    await catalogReady; // the daily refresh may start before the catalog is loaded
    const l = layers.get(slug);
    const up = l?._geo;
    if (!l || !up) throw new Error(`unknown qld layer ${slug}`); // removed upstream: keep old copy, LRU evicts it
    if (up.type === 'file' || up.type === 'ckan-ds') throw new Error(`no fetch recipe for ${slug} (rebuild catalog)`);
    const fc = await (up.type === 'osm' ? osmGate : apiGate)(() => fetchStatic(up));
    const json = JSON.stringify(fc);
    if (json.length > MAX_JSON && (up.type === 'arcgis' || up.type === 'ckan-sql')) {
      state.demoted[slug] = `static payload ${(json.length / 1e6).toFixed(0)} MB`;
      saveState();
      setCatalog(current);
      throw new TooBig(slug);
    }
    state.counts[slug] = fc.features.length;
    saveState();
    const e = layers.get(slug);
    if (e) e.featureCount = fc.features.length;
    return json;
  },
  { maxBytes: GEO_BUDGET },
);

// Catalog loader = (incremental) rebuild from the APIs. First builds publish partial catalogs as stages finish.
export let buildOnly: Stage[] | undefined; // harvest CLI: --only=
export const setBuildOnly = (s?: Stage[]) => (buildOnly = s);
export const catalogCache = new DiskCache(
  CATALOG_NS,
  async () => {
    const c = await buildCatalog(current.layers, { publish: setCatalog, only: buildOnly });
    setCatalog(c);
    return JSON.stringify(c);
  },
  { maxBytes: 32 * 1024 * 1024 },
);

let markReady: () => void = () => {};
export const catalogReady = new Promise<void>((r) => (markReady = r));

// Load the catalog: disk copy if present (refreshed in background when > 24 h old, or immediately if it is a legacy
// v1 catalog without fetch recipes), else built from the APIs (partial catalogs are served while that runs).
export async function loadCatalog() {
  await catalogCache.whenReady();
  try {
    if (catalogCache.has('catalog')) {
      const c: QldCatalog = JSON.parse(zlib.gunzipSync(await catalogCache.getGz('catalog')).toString('utf8'));
      if (!current.generated || c.generated > current.generated) setCatalog(c);
      markReady();
      if (c.version !== 2) catalogCache.refresh('catalog').catch((err) => console.error('qld: catalog rebuild failed', err));
      return;
    }
    markReady(); // nothing on disk: partial catalogs are published while the first build runs
    await catalogCache.getGz('catalog');
  } finally {
    markReady();
  }
}
