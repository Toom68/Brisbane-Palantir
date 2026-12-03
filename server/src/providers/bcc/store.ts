// BCC storage: manifest state + two DiskCaches (API-first, persisted hot set, refreshed daily by the global
// scheduler in lib/diskcache.ts and by POST /api/cache/refresh).
//   bcc-catalog / "manifest"  -> merged catalog (ODS + hub), rebuilt incrementally
//   bcc-geo / <layer key>     -> static-geo layers (cleaned GeoJSON), LRU within GEO_BUDGET
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { DiskCache } from '../../lib/diskcache.ts';
import { dataPath } from '../../lib/paths.ts';
import type { LayerEntry } from '../../../../shared/types.ts';
import { BCC_DIR, CATALOG_NS, GEO_BUDGET, GEO_NS, HUB_META_FILE, STATE_FILE, minZoomFor, sleep, type Item, type Manifest } from './common.ts';
import { buildManifest, fetchHubItems, fetchHubMeta, fetchOdsCatalog, type HubMeta } from './build.ts';
import { staticJson } from './fetch.ts';

const readJson = <T>(f: string, d: T): T => {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return d;
  }
};
export const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(`${f}.tmp`, JSON.stringify(v));
  fs.renameSync(`${f}.tmp`, f);
};

// ---- one-off migration of the first-generation layout (data/bcc/geo/*.geojson.gz, data/bcc/catalog.json)
// into DiskCache's layout (data/cache/<ns>/<encodeURIComponent(key)>.gz + index.json). Runs before caches load.
function migrateLegacy() {
  const adopt = (ns: string, files: { key: string; src: string; gz?: boolean }[]) => {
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
    const geoDir = path.join(BCC_DIR, 'geo');
    if (fs.existsSync(geoDir)) {
      const files = fs.readdirSync(geoDir).filter((f) => f.endsWith('.geojson.gz'));
      adopt(GEO_NS, files.map((f) => ({ key: f.replace(/\.geojson\.gz$/, ''), src: path.join(geoDir, f), gz: true })));
      fs.rmSync(geoDir, { recursive: true, force: true });
    }
    const cat = path.join(BCC_DIR, 'catalog.json');
    if (fs.existsSync(cat)) adopt(CATALOG_NS, [{ key: 'manifest', src: cat }]);
    fs.rmSync(path.join(BCC_DIR, 'harvest-report.json'), { force: true });
  } catch (err) {
    console.error('bcc: legacy migration failed', err);
  }
}
migrateLegacy();

// ---- manifest state
let items: Item[] = [];
let byKey = new Map<string, Item>();
let entries: LayerEntry[] = [];
export let built = '';
export const getItem = (key: string) => byKey.get(key);
export const getEntries = () => entries;
export const allItems = () => items;

export function setManifest(m: Manifest) {
  items = applyDemotions(m).items;
  built = m.built;
  byKey = new Map(items.map((i) => [i.key, i]));
  entries = items.map((i) => i.e);
}

// Static layers that turned out too big are demoted to remote-geo (persisted, survives catalog rebuilds).
const state = readJson<{ demoted: Record<string, string> }>(STATE_FILE, { demoted: {} });
function applyDemotions(m: Manifest): Manifest {
  for (const it of m.items) {
    if (it.e.kind === 'static-geo' && state.demoted[it.key]) {
      it.e.kind = 'remote-geo';
      it.e.minZoom = Math.max(12, minZoomFor(it.e.featureCount));
    }
  }
  return m;
}
function demote(it: Item, reason: string) {
  state.demoted[it.key] = reason;
  writeJson(STATE_FILE, state);
  applyDemotions({ built, items: [it] });
}
export class TooBig extends Error {}

// Gate for upstream-heavy loads: at most 2 at once, starts spaced >= 300 ms (staggers daily refreshes).
let active = 0;
let lastStart = 0;
const queue: (() => void)[] = [];
async function gate<T>(fn: () => Promise<T>): Promise<T> {
  while (active >= 2) await new Promise<void>((r) => queue.push(r));
  active++;
  const wait = lastStart + 300 - Date.now();
  lastStart = Math.max(Date.now(), lastStart + 300);
  if (wait > 0) await sleep(wait);
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

export const geoCache = new DiskCache(
  GEO_NS,
  (key) =>
    gate(async () => {
      const it = byKey.get(key);
      if (!it) throw new Error(`unknown bcc layer ${key}`); // e.g. removed upstream: keep old copy, LRU evicts it
      const json = await staticJson(it);
      if (json === null) {
        demote(it, 'too large for static export');
        throw new TooBig(key);
      }
      return json;
    }),
  { maxBytes: GEO_BUDGET },
);

// Full catalog rebuild: 1 ODS call + ~22 hub search pages + hub FeatureServer metadata only for new/modified services.
export async function buildFull(log: (s: string) => void = () => {}): Promise<Manifest> {
  const ods = await fetchOdsCatalog();
  if (!items.length) setManifest(buildManifest(ods, [], {})); // ODS-only catalog while the hub part loads
  log(`bcc: ODS ${ods.length} datasets`);
  const hub = await fetchHubItems();
  const meta = readJson<HubMeta>(HUB_META_FILE, {});
  await fetchHubMeta(hub, meta, { concurrency: 3, log, save: () => writeJson(HUB_META_FILE, meta) });
  writeJson(HUB_META_FILE, meta);
  const m = buildManifest(ods, hub, meta);
  setManifest(m);
  log(`bcc: catalog built, ${m.items.length} layers`);
  return m;
}

export const catalogCache = new DiskCache(CATALOG_NS, async () => JSON.stringify(await buildFull((s) => console.log(s))), {
  maxBytes: 32 * 1024 * 1024,
});

// Load the manifest (disk copy if present — refreshed in background when > 24 h old — else built from the APIs).
export async function loadCatalog() {
  const m: Manifest = JSON.parse(zlib.gunzipSync(await catalogCache.getGz('manifest')).toString('utf8'));
  if (!built || m.built > built) setManifest(m);
}

export const cacheReady = (c: DiskCache) => c.whenReady();
export const cacheMeta = (c: DiskCache, key: string) => c.meta(key);
export const forceRefresh = (c: DiskCache, key: string) => c.refresh(key);
