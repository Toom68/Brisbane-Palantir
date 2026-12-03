// Brisbane City Council provider: every dataset of data.brisbane.qld.gov.au (Opendatasoft) + the Spatial Brisbane
// ArcGIS Hub layers not duplicated there. API-first: catalog + static layers live in DiskCaches (see store.ts), fetched
// lazily, persisted, refreshed daily; scripts/bcc/harvest.ts is an optional pre-warm.
import zlib from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Provider } from '../../lib/provider.ts';
import { TtlCache } from '../../lib/http.ts';
import { REMOTE_CAP, REMOTE_CAP_MAX, gzip, odsCallsToday, type Item } from './common.ts';
import { fetchBBox, fetchRecords, staticJson, type BBox } from './fetch.ts';
import { TooBig, built, cacheMeta, catalogCache, forceRefresh, geoCache, getEntries, getItem, loadCatalog } from './store.ts';

// ---- response helpers
const GEO_TYPE = 'application/geo+json';
function sendGz(req: FastifyRequest, reply: FastifyReply, gz: Buffer, maxAge: number) {
  reply.header('content-type', GEO_TYPE).header('cache-control', `public, max-age=${maxAge}`).header('vary', 'accept-encoding');
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return reply.header('content-encoding', 'gzip').send(gz);
  return reply.send(zlib.gunzipSync(gz));
}

function parseBBox(s: unknown): BBox | null {
  if (typeof s !== 'string') return null;
  const b = s.split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x)) || b[0] >= b[2] || b[1] >= b[3]) return null;
  return b as BBox;
}
// Snap outward to a grid so nearby viewports share cache entries.
function snap([w, s, e, n]: BBox): BBox {
  const span = Math.max(e - w, n - s);
  const g = span < 0.05 ? 0.0025 : span < 0.2 ? 0.01 : span < 1 ? 0.05 : 0.25;
  const f = (x: number, up: boolean) => Number(((up ? Math.ceil : Math.floor)(x / g) * g).toFixed(6));
  return [f(w, false), f(s, false), f(e, true), f(n, true)];
}

const remoteCache = new TtlCache<Buffer>(10 * 60_000, 150);
const liveCaches = new Map<number, TtlCache<Buffer>>();
const recordsCache = new TtlCache<unknown>(10 * 60_000, 500); // ODS quota: 5,000 calls/day/IP

async function remote(item: Item, bbox: BBox, cap: number): Promise<Buffer> {
  const sb = snap(bbox);
  return remoteCache.get(`${item.key}|${sb.join(',')}|${cap}`, async () => gzip(JSON.stringify(await fetchBBox(item, sb, cap))));
}

const iso = (t?: number) => (t ? new Date(t).toISOString() : null);

export const bccProvider: Provider = {
  name: 'bcc',

  async init() {
    await loadCatalog();
  },

  catalog: () => getEntries(),

  routes(app) {
    // Status; ?keys=a,b shows per-layer cache timestamps.
    app.get<{ Querystring: { keys?: string } }>('/api/bcc/status', async (req) => {
      const kinds: Record<string, number> = {};
      for (const e of getEntries()) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
      const keys = req.query.keys?.split(',').filter(Boolean) ?? [];
      const cat = cacheMeta(catalogCache, 'manifest');
      return {
        built,
        catalogFetchedAt: iso(cat?.fetchedAt),
        layers: getEntries().length,
        kinds,
        cache: [catalogCache.status(), geoCache.status()],
        odsCalls: odsCallsToday(),
        layersCached: Object.fromEntries(keys.map((k) => [k, ((m) => m && { bytes: m.bytes, fetchedAt: iso(m.fetchedAt), accessedAt: iso(m.accessedAt) })(cacheMeta(geoCache, k))])),
      };
    });

    // Force re-download of specific static layers (?keys=a,b) and/or the catalog (?catalog=1). Stale copy kept on failure.
    app.post<{ Querystring: { keys?: string; catalog?: string } }>('/api/bcc/refresh', async (req) => {
      const out: Record<string, string> = {};
      if (req.query.catalog) {
        await forceRefresh(catalogCache, 'manifest').then(() => (out.catalog = 'ok'), (e) => (out.catalog = String(e.message ?? e)));
      }
      for (const k of req.query.keys?.split(',').filter(Boolean) ?? []) {
        await forceRefresh(geoCache, k).then(() => (out[k] = 'ok'), (e) => (out[k] = String(e.message ?? e)));
      }
      return out;
    });

    app.get<{ Params: { key: string }; Querystring: { bbox?: string; limit?: string } }>('/api/bcc/geo/:key', async (req, reply) => {
      const item = getItem(req.params.key);
      if (!item || item.e.kind === 'table') return reply.code(404).send({ error: 'unknown bcc geo layer' });
      const bbox = parseBBox(req.query.bbox);
      if (req.query.bbox !== undefined && !bbox) return reply.code(400).send({ error: 'bbox must be w,s,e,n in WGS84' });
      const cap = Math.max(1, Math.min(Number(req.query.limit) || REMOTE_CAP, REMOTE_CAP_MAX));
      try {
        const { refreshSeconds = 900 } = item.e;
        if (item.e.kind === 'live') {
          let c = liveCaches.get(refreshSeconds);
          if (!c) liveCaches.set(refreshSeconds, (c = new TtlCache<Buffer>(Math.max(30, refreshSeconds - 30) * 1000, 100)));
          const gz = await c.get(item.key, async () => {
            const json = await staticJson(item);
            if (json === null) throw new Error('live layer too large');
            return gzip(json);
          });
          return sendGz(req, reply, gz, Math.floor(refreshSeconds / 2));
        }
        if (item.e.kind === 'static-geo') {
          try {
            return sendGz(req, reply, await geoCache.getGz(item.key), 3600);
          } catch (err) {
            if (!(err instanceof TooBig)) throw err;
            if (!bbox) return reply.code(413).send({ error: 'layer too large for a full export; pass ?bbox=w,s,e,n', minZoom: item.e.minZoom });
          }
        }
        if (!bbox) return reply.code(400).send({ error: 'remote-geo layer: ?bbox=w,s,e,n (WGS84) is required', minZoom: item.e.minZoom });
        return sendGz(req, reply, await remote(item, bbox, cap), 300);
      } catch (err) {
        req.log.warn({ err, key: item.key }, 'bcc geo fetch failed');
        return reply.code(502).send({ error: 'upstream fetch failed', detail: String((err as Error).message ?? err).slice(0, 300) });
      }
    });

    app.get<{ Params: { key: string }; Querystring: { limit?: string; offset?: string; q?: string } }>('/api/bcc/records/:key', async (req, reply) => {
      const item = getItem(req.params.key);
      if (!item) return reply.code(404).send({ error: 'unknown bcc layer' });
      const limit = Number(req.query.limit) || 50;
      const offset = Number(req.query.offset) || 0;
      const q = req.query.q?.trim() || undefined;
      try {
        return await recordsCache.get(`${item.key}|${limit}|${offset}|${q ?? ''}`, () => fetchRecords(item, limit, offset, q));
      } catch (err) {
        req.log.warn({ err, key: item.key }, 'bcc records fetch failed');
        return reply.code(502).send({ error: 'upstream fetch failed', detail: String((err as Error).message ?? err).slice(0, 300) });
      }
    });
  },
};

