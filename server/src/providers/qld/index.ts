// Queensland Government + federal (ABS, Digital Atlas, data.gov.au) + OpenStreetMap layers relevant to Brisbane.
// API-first, then hybrid: catalog and static layers live in DiskCaches (store.ts), refreshed daily; remote layers are
// proxied per viewport; tables are proxied from CKAN datastore_search.
import zlib from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Provider } from '../../lib/provider.ts';
import { TtlCache } from '../../lib/http.ts';
import { ckanRecords } from './ckan.ts';
import { fetchBBox } from './fetchers.ts';
import { BRISBANE_BBOX, type BBox } from './types.ts';
import { TooBig, catalogCache, geoCache, getCatalog, getEntries, getLayer, loadCatalog } from './store.ts';

const CAP = 5000;
const remoteCache = new TtlCache<string>(10 * 60_000, 40); // bodies can be several MB each
const recCache = new TtlCache<unknown>(5 * 60_000, 300);
const iso = (t?: number) => (t ? new Date(t).toISOString() : null);

function parseBbox(s: unknown): BBox | null {
  const b = String(s ?? '').split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x)) || b[0] >= b[2] || b[1] >= b[3]) return null;
  return b as BBox;
}

function sendGz(req: FastifyRequest, reply: FastifyReply, gz: Buffer, maxAge: number) {
  reply.header('content-type', 'application/geo+json').header('cache-control', `public, max-age=${maxAge}`).header('vary', 'accept-encoding');
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return reply.header('content-encoding', 'gzip').send(gz);
  return reply.send(zlib.gunzipSync(gz));
}

async function remote(slug: string, bbox: BBox): Promise<string> {
  const up = getLayer(slug)?._geo;
  if (!up) throw new Error('unknown layer');
  const r = bbox.map((x) => Number(x.toFixed(4))) as BBox; // round for cache hits
  return remoteCache.get(`${slug}|${r.join(',')}`, async () => JSON.stringify(await fetchBBox(up, r, CAP)));
}

const fail = (reply: FastifyReply, err: unknown) => reply.code(502).send({ error: 'upstream failed', detail: String((err as Error)?.message ?? err) });

export const qldProvider: Provider = {
  name: 'qld',
  async init() {
    await loadCatalog();
  },
  catalog: () => getEntries(),
  routes(app) {
    // ?keys=a,b shows per-layer cache timestamps
    app.get<{ Querystring: { keys?: string } }>('/api/qld/status', async (req) => {
      const c = getCatalog();
      const kinds: Record<string, number> = {};
      for (const e of getEntries()) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
      const keys = req.query.keys?.split(',').filter(Boolean) ?? [];
      return {
        catalog: { generated: c.generated || null, version: c.version ?? 1, complete: c.complete ?? true, fetchedAt: iso(catalogCache.meta('catalog')?.fetchedAt) },
        layers: getEntries().length,
        kinds,
        cache: [catalogCache.status(), geoCache.status()],
        layersCached: Object.fromEntries(keys.map((k) => [k, ((m) => m && { bytes: m.bytes, fetchedAt: iso(m.fetchedAt), accessedAt: iso(m.accessedAt) })(geoCache.meta(k))])),
      };
    });

    // Force re-download of specific static layers (?keys=a,b) and/or a catalog rebuild (?catalog=1). Old copy kept on failure.
    app.post<{ Querystring: { keys?: string; catalog?: string } }>('/api/qld/refresh', async (req) => {
      const out: Record<string, string> = {};
      const err = (e: any) => String(e?.message ?? e);
      for (const k of req.query.keys?.split(',').filter(Boolean) ?? [])
        await geoCache.refresh(k).then(() => (out[k] = 'ok'), (e) => (out[k] = err(e)));
      if (req.query.catalog) await catalogCache.refresh('catalog').then(() => (out.catalog = 'ok'), (e) => (out.catalog = err(e)));
      return out;
    });

    // static-geo: whole-Brisbane GeoJSON from the qld-geo DiskCache (lazy first fetch, daily refresh, stale-while-refresh)
    app.get<{ Params: { slug: string } }>('/api/qld/geo/:slug', async (req, reply) => {
      const { slug } = req.params;
      const l = getLayer(slug);
      if (!l || l.kind === 'table') return reply.code(404).send({ error: 'unknown layer' });
      if (l.kind === 'static-geo' || geoCache.has(slug)) {
        try {
          return sendGz(req, reply, await geoCache.getGz(slug), 3600);
        } catch (err) {
          if (!(err instanceof TooBig)) return fail(reply, err);
        }
      }
      // demoted (too big for static): serve a capped whole-Brisbane query instead
      try {
        return reply.header('content-type', 'application/geo+json').send(await remote(slug, BRISBANE_BBOX));
      } catch (err) {
        return fail(reply, err);
      }
    });

    // remote-geo: bbox-proxied queries against ArcGIS REST or CKAN datastore SQL
    app.get<{ Params: { slug: string }; Querystring: { bbox?: string } }>('/api/qld/bbox/:slug', async (req, reply) => {
      const l = getLayer(req.params.slug);
      if (!l || !l._geo || !['arcgis', 'ckan-sql'].includes(l._geo.type)) return reply.code(404).send({ error: 'unknown layer' });
      const bbox = parseBbox(req.query.bbox);
      if (!bbox) return reply.code(400).send({ error: 'bbox=w,s,e,n required' });
      try {
        return reply.header('content-type', 'application/geo+json').header('cache-control', 'public, max-age=600').send(await remote(req.params.slug, bbox));
      } catch (err) {
        req.log.warn({ err, layer: l.id }, 'qld bbox query failed');
        return fail(reply, err);
      }
    });

    // table: rows proxied from CKAN datastore_search
    app.get<{ Params: { slug: string }; Querystring: { limit?: string; offset?: string; q?: string } }>('/api/qld/records/:slug', async (req, reply) => {
      const l = getLayer(req.params.slug);
      const up = l?._rec;
      if (!l || up?.type !== 'ckan-ds') return reply.code(404).send({ error: 'unknown table' });
      const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 1000);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const q = req.query.q?.trim() || undefined;
      try {
        return await recCache.get(`${req.params.slug}|${limit}|${offset}|${q ?? ''}`, () => ckanRecords(up.base, up.resourceId, { limit, offset, q }));
      } catch (err) {
        return fail(reply, err);
      }
    });
  },
};
