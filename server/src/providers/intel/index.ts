// "intel" provider: extra Brisbane-relevant sources not covered elsewhere —
//  * neighbouring SEQ council open-data portals (ArcGIS Hub + data.gov.au CKAN), every dataset;
//  * Queensland Police crime data (mesh block / SA2 / division choropleths, recent offences, camera sites);
//  * ACMA radiocommunications sites; Wikidata geotagged entities; ~45 extended OpenStreetMap categories; iNaturalist.
// API-first: static layers are fetched from upstream on first use and persisted in the intel DiskCaches (150 MB total,
// refreshed daily); remote-geo layers are proxied per bbox through a small in-memory gzip TTL cache.
import fs from 'node:fs/promises';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { LayerEntry, RecordsResponse } from '../../../../shared/types.ts';
import type { Provider } from '../../lib/provider.ts';
import { TtlCache } from '../../lib/http.ts';
import { sendGz } from '../../lib/diskcache.ts';
import { dataPath } from '../../lib/paths.ts';
import { acmaLayers } from './acma.ts';
import { COUNCILS, councilStatus, loadCouncils } from './councils.ts';
import { extraLayers } from './extras.ts';
import { osmLayers } from './osm.ts';
import { qpsLayers } from './qps.ts';
import { wikidataLayers } from './wikidata.ts';
import {
  CAP,
  type FC,
  type IntelLayer,
  type Props,
  cachedJson,
  geoCache,
  geomKindOf,
  getCount,
  metaCache,
  pageRows,
  parseBbox,
  registerLoader,
  setCount,
  tableCache,
} from './util.ts';

const STATIC: IntelLayer[] = [...qpsLayers, ...acmaLayers, ...wikidataLayers, ...osmLayers, ...extraLayers];
const councilLayers = new Map<string, IntelLayer[]>();
let bySlug = new Map<string, IntelLayer>();
let catalogCache: LayerEntry[] = [];

const slugOf = (l: IntelLayer) => l.entry.id.slice('intel:'.length);
function rebuild() {
  const all = [...STATIC, ...[...councilLayers.values()].flat()];
  bySlug = new Map(all.map((l) => [slugOf(l), l]));
  catalogCache = all.map((l) => {
    const n = getCount(slugOf(l));
    return n !== undefined && l.entry.kind !== 'remote-geo' && l.entry.kind !== 'table' ? { ...l.entry, featureCount: n } : l.entry;
  });
}
rebuild();

// Static GeoJSON persisted under "layer:<slug>"; records remember the feature count and refine the geometry kind.
registerLoader('layer', async (slug) => {
  const l = bySlug.get(slug);
  if (!l?.geo) throw new Error(`unknown static layer ${slug}`);
  const fc = await l.geo();
  setCount(slug, fc.features.length);
  if (l.entry.geometry === 'mixed' && fc.features.length) l.entry.geometry = geomKindOf(fc.features);
  queueMicrotask(rebuild);
  return fc;
});

const bboxCache = new TtlCache<Buffer>(10 * 60_000, 60); // gzipped remote-geo responses
const recCache = new TtlCache<RecordsResponse>(5 * 60_000, 200);
const propsMem = new TtlCache<Props[]>(5 * 60_000, 3);
const warming = new Map<string, Promise<unknown>>();
const errors = new Map<string, string>();

const msg = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 300);

async function staticGz(slug: string, l: IntelLayer, reply: FastifyReply) {
  const key = `layer:${slug}`;
  // Slow builders (ACMA paging) run in the background; reply 503 until ready.
  if (l.entry.tags?.includes('slow') && !geoCache.has(key)) {
    if (!warming.has(slug))
      warming.set(
        slug,
        geoCache
          .getGz(key)
          .catch((err) => errors.set(slug, msg(err)))
          .finally(() => warming.delete(slug)),
      );
    return reply.code(503).header('retry-after', '120').send({ error: 'layer is being built from upstream, retry in a few minutes', warming: true, lastError: errors.get(slug) });
  }
  const gz = await geoCache.getGz(key);
  errors.delete(slug);
  return sendGz(reply, gz, 'application/geo+json', 3600);
}

async function backfillCounts() {
  let changed = false;
  for (const [slug, l] of bySlug) {
    if (l.entry.kind !== 'static-geo' || getCount(slug) !== undefined) continue;
    try {
      // read the DiskCache file directly (same naming as DiskCache) so stale entries don't trigger a refetch burst
      const gz = await fs.readFile(dataPath('cache', 'intel-geo', encodeURIComponent(`layer:${slug}`).slice(0, 200) + '.gz')).catch(() => null);
      if (!gz) continue;
      if (gz.length > 4 * 1024 * 1024) continue; // skip very large payloads to keep memory modest
      const text = gunzipSync(gz).toString('utf8');
      setCount(slug, (text.match(/"type":"Feature"/g) ?? []).length);
      changed = true;
    } catch {}
    await new Promise((r) => setTimeout(r, 20));
  }
  if (changed) rebuild();
}

export const intelProvider: Provider = {
  name: 'intel',

  async init() {
    // Council manifests: read from disk when cached (fast), otherwise built from the portal APIs (a few minutes).
    await loadCouncils((key, layers) => {
      councilLayers.set(key, layers);
      rebuild();
    });
    // Feature counts for layers already on disk (e.g. after a crash lost counts.json), computed gently in the background.
    setTimeout(() => backfillCounts().catch(() => {}), 30_000).unref();
    // Pick up manifests rebuilt by the daily DiskCache refresh.
    setInterval(() => loadCouncils((key, layers) => (councilLayers.set(key, layers), rebuild())).catch(() => {}), 6 * 3600_000).unref();
  },

  catalog: () => catalogCache,

  routes(app: FastifyInstance) {
    app.get('/api/intel/status', async () => {
      const kinds: Record<string, number> = {};
      const themes: Record<string, number> = {};
      for (const e of catalogCache) {
        kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
        themes[e.theme] = (themes[e.theme] ?? 0) + 1;
      }
      return {
        layers: catalogCache.length,
        kinds,
        themes,
        councils: COUNCILS.map((c) => councilStatus.get(c.key) ?? { key: c.key, name: c.name, layers: 0, pending: true }),
        warming: [...warming.keys()],
        errors: Object.fromEntries(errors),
        caches: [geoCache.status(), metaCache.status(), tableCache.status()],
      };
    });

    app.get('/api/intel/layers', async () => catalogCache);

    app.get<{ Params: { slug: string }; Querystring: { bbox?: string } }>('/api/intel/geo/:slug', async (req, reply) => {
      const { slug } = req.params;
      const l = bySlug.get(slug);
      if (!l?.geo || l.entry.kind === 'table') return reply.code(404).send({ error: `unknown intel layer ${slug}` });
      try {
        if (l.entry.kind !== 'remote-geo') return await staticGz(slug, l, reply);
        const bbox = parseBbox(req.query.bbox);
        if (!bbox) return reply.code(400).send({ error: 'bbox=w,s,e,n (WGS84) required for remote-geo layers' });
        const r = bbox.map((x) => Math.round(x * 1000) / 1000) as typeof bbox; // ~100 m grid for cache hits
        const gz = await bboxCache.get(`${slug}|${r.join(',')}`, async () => {
          const fc: FC = await l.geo!(r);
          if (fc.features.length > CAP) (fc.features.length = CAP), (fc.truncated = true);
          return gzipSync(JSON.stringify(fc));
        });
        errors.delete(slug);
        return sendGz(reply, gz, 'application/geo+json', 300);
      } catch (err) {
        errors.set(slug, msg(err));
        req.log.warn({ err, layer: slug }, 'intel geo failed');
        return reply.code(502).send({ error: 'upstream failed', detail: msg(err) });
      }
    });

    app.get<{ Params: { slug: string }; Querystring: { limit?: string; offset?: string; q?: string } }>('/api/intel/records/:slug', async (req, reply) => {
      const { slug } = req.params;
      const l = bySlug.get(slug);
      if (!l) return reply.code(404).send({ error: `unknown intel layer ${slug}` });
      const q = {
        limit: Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 5000),
        offset: Math.max(Number(req.query.offset ?? 0) || 0, 0),
        q: req.query.q?.trim() || undefined,
      };
      try {
        if (l.records) return await recCache.get(`${slug}|${q.limit}|${q.offset}|${q.q ?? ''}`, () => l.records!(q));
        if (l.entry.kind === 'static-geo' && l.geo) {
          if (l.entry.tags?.includes('slow') && !geoCache.has(`layer:${slug}`)) return reply.code(503).send({ error: 'layer is being built', warming: true });
          const rows = await propsMem.get(slug, async () => (await cachedJson<FC>(geoCache, `layer:${slug}`)).features.map((f) => f.properties));
          return pageRows(rows, q, l.entry.fields);
        }
        return reply.code(404).send({ error: 'no records for this layer (use the bbox GeoJSON endpoint)' });
      } catch (err) {
        errors.set(slug, msg(err));
        req.log.warn({ err, layer: slug }, 'intel records failed');
        return reply.code(502).send({ error: 'upstream failed', detail: msg(err) });
      }
    });
  },
};

// Used by scripts/intel/harvest.ts to pre-build manifests and warm static layers (optional).
export async function warmIntel(opts: { councils?: boolean; layers?: string[] | 'all' } = {}, log: (s: string) => void = console.log) {
  if (opts.councils !== false) {
    await loadCouncils((key, layers) => {
      councilLayers.set(key, layers);
      rebuild();
      log(`council ${key}: ${layers.length} layers`);
    });
  }
  const want = opts.layers === 'all' ? STATIC.filter((l) => l.entry.kind === 'static-geo').map(slugOf) : (opts.layers ?? []);
  for (const slug of want) {
    try {
      // read the DiskCache file directly (same naming as DiskCache) so stale entries don't trigger a refetch burst
      const gz = await fs.readFile(dataPath('cache', 'intel-geo', encodeURIComponent(`layer:${slug}`).slice(0, 200) + '.gz'));
      log(`${slug}: ${getCount(slug) ?? '?'} features, ${gz.length} bytes gz`);
    } catch (err) {
      log(`${slug}: FAILED ${msg(err)}`);
    }
  }
  return { layers: catalogCache.length };
}
