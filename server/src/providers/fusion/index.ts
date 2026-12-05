// "fusion" provider: the ontology layer. Fuses every other provider's data into entities, links, events, dossiers,
// a situation report, search, "what is here" and area-of-interest analysis. Data is pulled in-process via
// app.inject() (and the transit provider's in-memory state), cached and precomputed on intervals.
//
//   GET  /api/fusion/events?since=&limit=&category=a,b&severity=&active=1&sort=rank|time&bbox=w,s,e,n
//   GET  /api/fusion/events.geojson            (same filters; Points with severity/category props — catalog layer fusion:events)
//   GET  /api/fusion/brief                     SitRep
//   GET  /api/fusion/search?q=&limit=&types=a,b
//   GET  /api/fusion/entity/:type/:id[?lon=&lat=]  Dossier
//   GET  /api/fusion/place?lon=&lat=&radius=   Dossier for a map point
//   POST /api/fusion/area  { polygon } | { bbox } → AreaReport
//   GET  /api/fusion/status                    loader/feeds health, memory
import type { FastifyInstance } from 'fastify';
import type { LayerEntry, Severity } from '../../../../shared/types.ts';
import type { Provider } from '../../lib/provider.ts';
import { TtlCache } from '../../lib/http.ts';
import { buildBrief, sample } from './brief.ts';
import { NotFound, dossier } from './dossier.ts';
import { type EventQuery, SEV, derive, lastDerive, logSize, queryEvents } from './events.ts';
import { G, loadGazetteer, loadLayers, missingSteps } from './gazetteer.ts';
import { L, refreshLive } from './live.ts';
import { areaReport, placeDossier } from './place.ts';
import { indexSize, search } from './search.ts';
import { hasApp, health, setApp } from './sources.ts';

const log = (...a: unknown[]) => console.log('[fusion]', ...a);
const LIVE_MS = 30_000, SAMPLE_MS = 60_000, GAZ_RETRY_MS = 5 * 60_000, GAZ_REFRESH_MS = 6 * 3600_000, LAYERS_MS = 15 * 60_000;

const dossierCache = new TtlCache<unknown>(15_000, 150);
const placeCache = new TtlCache<unknown>(20_000, 100);
const briefCache = new TtlCache<unknown>(10_000, 1);
let ready = false;

async function tick() {
  try {
    await refreshLive();
    derive();
  } catch (err) {
    log('live refresh failed', (err as Error).message);
  }
}

function loop(fn: () => Promise<unknown> | unknown, ms: number) {
  const run = async () => {
    try { await fn(); } catch (err) { log('loop error', (err as Error).message); }
    setTimeout(run, ms).unref();
  };
  setTimeout(run, ms).unref();
}

async function start() {
  // wait until routes are wired and the server is listening
  for (let i = 0; i < 120 && !hasApp(); i++) await new Promise((r) => setTimeout(r, 500));
  await new Promise((r) => setTimeout(r, 3000));
  await tick(); // live first: the event stream is useful before the gazetteer finishes
  await loadGazetteer(log, new Set(['transit', 'suburbs']));
  derive();
  ready = true;
  loop(tick, LIVE_MS);
  loop(sample, SAMPLE_MS);
  sample();
  await loadGazetteer(log, missingSteps());
  derive();
  log(`gazetteer ready: ${G.suburbs.length} suburbs, ${G.sa2.size} SA2, ${G.divisions.length} divisions, ${G.stops.length} stops, ${G.routes.length} routes, ${G.assets.length} assets, ${G.wiki.length} places, ${G.layers.length} layers; ${logSize()} events`);
  loop(async () => { const m = missingSteps(); if (m.size) await loadGazetteer(log, m); }, GAZ_RETRY_MS);
  loop(() => loadGazetteer(log), GAZ_REFRESH_MS);
  loop(loadLayers, LAYERS_MS);
}

function parseQuery(q: Record<string, string | undefined>): EventQuery {
  const bbox = q.bbox?.split(',').map(Number);
  return {
    since: q.since ? Number(q.since) : undefined,
    limit: Math.min(Math.max(Number(q.limit) || 200, 1), 2000),
    category: q.category ? q.category.split(',').filter(Boolean) : undefined,
    minSeverity: SEV.includes(q.severity as Severity) ? (q.severity as Severity) : undefined,
    active: q.active === '1' || q.active === 'true' ? true : q.active === '0' || q.active === 'false' ? false : undefined,
    sort: q.sort === 'time' ? 'time' : 'rank',
    bbox: bbox?.length === 4 && bbox.every(Number.isFinite) ? (bbox as [number, number, number, number]) : undefined,
  };
}

const SEV_COLOR: Record<Severity, string> = { info: '#7f8c8d', low: '#3498db', medium: '#f1c40f', high: '#e67e22', critical: '#e74c3c' };

export const fusionProvider: Provider = {
  name: 'fusion',

  async init() {
    start().catch((err) => log('start failed', err));
  },

  catalog(): LayerEntry[] {
    return [{
      id: 'fusion:events', provider: 'fusion', source: 'Brisbane Sentinel fusion', title: 'Fused intelligence events', theme: 'Intelligence',
      description: 'Unified, deduplicated, severity-ranked event stream fused from traffic, transit, aviation, power, hazards, weather, health and crime feeds (last 24 h). Colour by severity.',
      kind: 'live', geometry: 'point', dataUrl: '/api/fusion/events.geojson?active=1', refreshSeconds: 30, color: '#e67e22', featureCount: queryEvents({ active: true }).filter((e) => e.lon !== undefined).length,
      fields: [{ name: 'title', label: 'Event' }, { name: 'severity', label: 'Severity' }, { name: 'category', label: 'Category' }, { name: 'source', label: 'Source' }, { name: 'time', label: 'First seen', type: 'date' }],
      tags: ['fusion', 'events', 'realtime'],
    }];
  },

  routes(app: FastifyInstance) {
    setApp(app);
    const notReady = (reply: any) => (!ready ? reply.code(503).header('retry-after', '10').send({ error: 'fusion warming up' }) : null);

    app.get('/api/fusion/events', async (req, reply) => {
      reply.header('cache-control', 'no-cache');
      const events = queryEvents(parseQuery(req.query as any));
      return { events, generated: Math.floor((lastDerive || Date.now()) / 1000), total: logSize() };
    });

    app.get('/api/fusion/events.geojson', async (req, reply) => {
      reply.header('cache-control', 'no-cache').header('content-type', 'application/geo+json');
      const events = queryEvents({ ...parseQuery(req.query as any), limit: 2000 }).filter((e) => e.lon !== undefined);
      return {
        type: 'FeatureCollection',
        features: events.map((e) => ({
          type: 'Feature', id: e.id, geometry: { type: 'Point', coordinates: [e.lon, e.lat] },
          properties: {
            id: e.id, title: e.title, detail: e.detail ?? null, category: e.category, severity: e.severity, severityRank: SEV.indexOf(e.severity), color: SEV_COLOR[e.severity],
            source: e.source, time: new Date(e.time * 1000).toISOString(), active: e.active ?? true, entityType: e.entity?.type ?? null, entityId: e.entity?.id ?? null,
          },
        })),
      };
    });

    app.get('/api/fusion/brief', async (_req, reply) => notReady(reply) ?? briefCache.get('b', async () => buildBrief()));

    app.get('/api/fusion/search', async (req) => {
      const q = req.query as { q?: string; limit?: string; types?: string };
      const t0 = performance.now();
      const results = search(q.q ?? '', Math.min(Math.max(Number(q.limit) || 20, 1), 100), q.types ? new Set(q.types.split(',')) : undefined);
      return { results, tookMs: Math.round((performance.now() - t0) * 10) / 10 };
    });

    app.get('/api/fusion/entity/:type/:id', async (req, reply) => {
      const { type, id } = req.params as { type: string; id: string };
      const q = req.query as { lon?: string; lat?: string };
      const opts = { lon: q.lon !== undefined ? Number(q.lon) : undefined, lat: q.lat !== undefined ? Number(q.lat) : undefined };
      try {
        return await dossierCache.get(`${type}|${id}|${opts.lon ?? ''}|${opts.lat ?? ''}`, () => dossier(type, id, opts));
      } catch (err) {
        if (err instanceof NotFound) return reply.code(404).send({ error: err.message });
        req.log.warn({ err, type, id }, 'fusion dossier failed');
        return reply.code(500).send({ error: 'dossier failed', detail: String((err as Error).message ?? err) });
      }
    });

    app.get('/api/fusion/place', async (req, reply) => {
      const q = req.query as { lon?: string; lat?: string; radius?: string };
      const lon = Number(q.lon), lat = Number(q.lat), radius = Number(q.radius) || 400;
      if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return reply.code(400).send({ error: 'lon and lat required' });
      return placeCache.get(`${lon.toFixed(5)},${lat.toFixed(5)},${radius}`, () => placeDossier(lon, lat, radius));
    });

    app.post('/api/fusion/area', async (req, reply) => {
      try {
        return areaReport(req.body as any);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
    });

    app.get('/api/fusion/status', async (req) => ({
      ...((req.query as any).gc && (globalThis as any).gc ? ((globalThis as any).gc(), { heapUsedMB: Math.round(process.memoryUsage().heapUsed / 1e6), externalMB: Math.round(process.memoryUsage().external / 1e6) }) : {}),
      ready, loaded: [...G.loaded], missing: [...missingSteps()],
      counts: { suburbs: G.suburbs.length, sa2: G.sa2.size, divisions: G.divisions.length, stops: G.stops.length, routes: G.routes.length, assets: G.assets.length, places: G.wiki.length, layers: G.layers.length, live: L.ents.length, warnings: L.warnings.length, events: logSize(), searchIndex: indexSize() },
      liveUpdated: L.updated ? new Date(L.updated).toISOString() : null,
      health: Object.fromEntries([...health].map(([k, h]) => [k, { ok: h.ok, since: new Date(h.since).toISOString(), error: h.error }])),
      memoryMB: Math.round(process.memoryUsage().rss / 1e6),
    }));
  },
};
