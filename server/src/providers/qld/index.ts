// Queensland Government + federal (ABS, Digital Atlas) + OpenStreetMap layers relevant to Brisbane.
// Catalog is built offline by scripts/qld/harvest.ts into data/qld/catalog.json.
import fs from 'node:fs';
import zlib from 'node:zlib';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { LayerEntry } from '../../../../shared/types.ts';
import type { Provider } from '../../lib/provider.ts';
import { TtlCache } from '../../lib/http.ts';
import { dataPath } from '../../lib/paths.ts';
import { arcgisQuery } from './arcgis.ts';
import { ckanPoints, ckanRecords } from './ckan.ts';
import type { BBox, FC, QldCatalog, QldLayer } from './types.ts';

const CAP = 5000;
let layers = new Map<string, QldLayer>(); // keyed by slug (id without "qld:")
let publicCatalog: LayerEntry[] = [];
const geoCache = new TtlCache<string>(10 * 60_000, 40); // bodies can be several MB each
const recCache = new TtlCache<unknown>(5 * 60_000, 300);

function load() {
  const file = dataPath('qld', 'catalog.json');
  if (!fs.existsSync(file)) return;
  const cat = JSON.parse(fs.readFileSync(file, 'utf8')) as QldCatalog;
  layers = new Map(cat.layers.map((l) => [l.id.slice(4), l]));
  publicCatalog = cat.layers.map(({ _geo, _rec, ...pub }) => pub);
}

function parseBbox(s: unknown): BBox | null {
  const b = String(s ?? '').split(',').map(Number);
  if (b.length !== 4 || b.some((x) => !Number.isFinite(x)) || b[0] >= b[2] || b[1] >= b[3]) return null;
  return b as BBox;
}

const accepts = (req: FastifyRequest) => /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''));

function sendGeo(req: FastifyRequest, reply: FastifyReply, gz: Buffer, maxAge = 3600) {
  reply.header('content-type', 'application/geo+json').header('cache-control', `public, max-age=${maxAge}`).header('vary', 'accept-encoding');
  if (accepts(req)) return reply.header('content-encoding', 'gzip').send(gz);
  return reply.send(zlib.gunzipSync(gz));
}

export const qldProvider: Provider = {
  name: 'qld',
  async init() {
    load();
  },
  catalog: () => publicCatalog,
  routes(app: FastifyInstance) {
    load();
    app.get('/api/qld/status', async () => ({ layers: layers.size }));

    // static-geo: gzipped GeoJSON files written by the harvester
    app.get<{ Params: { slug: string } }>('/api/qld/geo/:slug', async (req, reply) => {
      const l = layers.get(req.params.slug);
      if (!l || l._geo?.type !== 'file') return reply.code(404).send({ error: 'unknown layer' });
      const f = dataPath('qld', l._geo.file);
      if (!fs.existsSync(f)) return reply.code(404).send({ error: 'data not harvested' });
      return sendGeo(req, reply, await fs.promises.readFile(f), 86400);
    });

    // remote-geo: bbox-proxied queries against ArcGIS REST or CKAN datastore SQL
    app.get<{ Params: { slug: string }; Querystring: { bbox?: string } }>('/api/qld/bbox/:slug', async (req, reply) => {
      const l = layers.get(req.params.slug);
      const up = l?._geo;
      if (!l || !up || up.type === 'file' || up.type === 'ckan-ds') return reply.code(404).send({ error: 'unknown layer' });
      const bbox = parseBbox(req.query.bbox);
      if (!bbox) return reply.code(400).send({ error: 'bbox=w,s,e,n required' });
      const r = bbox.map((x) => x.toFixed(4)) as unknown as BBox; // round for cache hits
      const key = `${req.params.slug}|${r.join(',')}`;
      try {
        const body = await geoCache.get(key, async () => {
          let fc: FC;
          if (up.type === 'arcgis') fc = await arcgisQuery(up, r.map(Number) as BBox, { cap: CAP, offsetDeg: (bbox[2] - bbox[0]) / 2500 });
          else fc = await ckanPoints(up.base, up.resourceId, up.lat, up.lon, r.map(Number) as BBox, CAP);
          return JSON.stringify(fc);
        });
        return reply.header('content-type', 'application/geo+json').header('cache-control', 'public, max-age=600').send(body);
      } catch (err) {
        req.log.warn({ err, layer: l.id }, 'qld bbox query failed');
        return reply.code(502).send({ error: 'upstream failed', detail: String((err as Error).message ?? err) });
      }
    });

    // table: rows proxied from CKAN datastore_search
    app.get<{ Params: { slug: string }; Querystring: { limit?: string; offset?: string; q?: string } }>('/api/qld/records/:slug', async (req, reply) => {
      const l = layers.get(req.params.slug);
      const up = l?._rec;
      if (!l || up?.type !== 'ckan-ds') return reply.code(404).send({ error: 'unknown table' });
      const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 1000);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const q = req.query.q?.trim() || undefined;
      try {
        return await recCache.get(`${req.params.slug}|${limit}|${offset}|${q ?? ''}`, () => ckanRecords(up.base, up.resourceId, { limit, offset, q }));
      } catch (err) {
        req.log.warn({ err, layer: l.id }, 'qld records failed');
        return reply.code(502).send({ error: 'upstream failed', detail: String((err as Error).message ?? err) });
      }
    });
  },
};
