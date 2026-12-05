// TransLink SEQ public transport: static GTFS network + live GTFS-RT vehicle positions, trip updates and alerts.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import zlib from 'node:zlib';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { LayerEntry, TransitMode } from '../../../../shared/types.ts';
import type { Provider } from '../../lib/provider.ts';
import { ROOT } from '../../lib/paths.ts';
import { type StaticData, gtfsPath, hasDerived, loadStatic, routeFor } from './static.ts';
import { departures, pollAlerts, pollVehicles, routeShapes, state, stats, vehicleDetail, vehiclesJson } from './realtime.ts';

const VEHICLE_POLL_MS = 12_000;
const ALERT_POLL_MS = 60_000;
const STATIC_REFRESH_MS = 24 * 3600_000;
const log = (...a: unknown[]) => console.log('[transit]', ...a);

let S: StaticData | null = null;
let building: Promise<boolean> | null = null;
const filtered = new Map<string, { json: string; gz: Buffer }>(); // per-query caches for network/stops filters (reset on static reload)

function reload() {
  const t0 = Date.now();
  S = loadStatic();
  filtered.clear();
  log(`static GTFS loaded in ${Date.now() - t0} ms (built ${S.meta.builtAt}, ${S.tripIds.length} trips, ${S.stops.length} stops)`);
}

// Run scripts/gtfs/build.ts in a child process (keeps the parse's memory/CPU out of the server process).
// The desktop build points GTFS_BUILD_SCRIPT at the bundled builder (plain node, no tsx loader).
const BUILD_SCRIPT = process.env.GTFS_BUILD_SCRIPT ?? 'scripts/gtfs/build.ts';
function runBuild(force = false): Promise<boolean> {
  building ??= new Promise<boolean>((resolve) => {
    log(`running GTFS build (${BUILD_SCRIPT})…`);
    const child = spawn(process.execPath, [...process.execArgv.filter((a) => !a.startsWith('--inspect')), BUILD_SCRIPT, ...(force ? ['--force'] : [])], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', (err) => { log('build spawn failed', err.message); resolve(false); });
    child.on('exit', (code) => resolve(code === 0));
  }).finally(() => { building = null; });
  return building;
}

async function refreshStatic() {
  if (!(await runBuild())) return log('GTFS refresh failed; keeping current static data');
  try {
    const builtAt = JSON.parse(fs.readFileSync(gtfsPath('meta.json'), 'utf8')).builtAt;
    if (!S || builtAt !== S.meta.builtAt) reload();
  } catch (err) { log('static reload failed', (err as Error).message); }
}

function loop(fn: () => Promise<void>, ms: number, name: string) {
  const tick = async () => {
    try { await fn(); } catch (err) { state.lastError = `${name}: ${(err as Error).message}`; log(`${name} poll failed (keeping last snapshot):`, (err as Error).message); }
    setTimeout(tick, ms).unref();
  };
  return tick();
}

// Send JSON, using a precompressed gzip buffer when the client accepts it.
function sendJson(req: FastifyRequest, reply: FastifyReply, json: string, gz?: Buffer, maxAge = 0) {
  reply.header('content-type', 'application/json; charset=utf-8').header('cache-control', maxAge ? `public, max-age=${maxAge}` : 'no-cache');
  if (gz && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return reply.header('content-encoding', 'gzip').header('vary', 'accept-encoding').send(gz);
  return reply.send(json || (gz ? zlib.gunzipSync(gz).toString('utf8') : ''));
}
const cachedFc = (key: string, make: () => object) => {
  let c = filtered.get(key);
  if (!c) { const json = JSON.stringify(make()); c = { json, gz: zlib.gzipSync(json) }; filtered.set(key, c); }
  return c;
};
const modeList = (m?: string) => (m ? new Set(m.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)) : null);
const needStatic = (reply: FastifyReply) => {
  if (S) return false;
  reply.code(503).send({ error: 'static GTFS not loaded yet', building: !!building });
  return true;
};

const VEHICLE_FIELDS = [
  { name: 'routeShortName', label: 'Route' }, { name: 'headsign', label: 'Destination' }, { name: 'mode', label: 'Mode' },
  { name: 'delaySeconds', label: 'Delay (s)', type: 'number' }, { name: 'stopName', label: 'Current/next stop' }, { name: 'label', label: 'Vehicle' },
];

export const transitProvider: Provider = {
  name: 'transit',

  async init() {
    if (hasDerived()) {
      try { reload(); } catch (err) { log('failed to load static GTFS, rebuilding:', (err as Error).message); }
    } else log('derived GTFS files missing in data/gtfs — building now (or run `npm run harvest:gtfs`)');
    loop(() => pollVehicles(S), VEHICLE_POLL_MS, 'vehicles');
    loop(pollAlerts, ALERT_POLL_MS, 'alerts');
    // refresh static daily (build skips download/parse if the zip's etag is unchanged); immediately if missing
    if (!S) await refreshStatic();
    setInterval(refreshStatic, STATIC_REFRESH_MS).unref();
  },

  catalog(): LayerEntry[] {
    const base = { provider: 'transit', source: 'TransLink', theme: 'Transport', sourceUrl: 'https://www.translink.com.au/about-translink/open-data' };
    const updated = S?.meta.builtAt;
    const live = (id: string, title: string, mode: string | null, color: string, description: string): LayerEntry => ({
      ...base, id, title, description, kind: 'live', geometry: 'point', refreshSeconds: 10, color, fields: VEHICLE_FIELDS,
      dataUrl: `/api/transit/vehicles${mode ? `?mode=${mode}` : ''}`, featureCount: mode ? state.vehicles.filter((f) => mode.split(',').includes(f.properties.mode)).length : state.vehicles.length,
      updated: state.feedTimestamp ? new Date(state.feedTimestamp * 1000).toISOString() : undefined, tags: ['realtime', 'gtfs-rt', 'vehicles'],
    });
    return [
      live('transit:vehicles', 'Live vehicles (all modes)', null, '#E463A4', 'Real-time position of every TransLink bus, train, ferry and tram in South East Queensland (GTFS-RT), with route, destination and delay.'),
      live('transit:vehicles-rail', 'Live trains', 'rail', '#2C7FB8', 'Real-time positions of Queensland Rail City network trains with delay information.'),
      live('transit:vehicles-ferry', 'Live ferries', 'ferry', '#41AB5D', 'Real-time positions of CityCat and CityFerry services on the Brisbane River.'),
      {
        ...base, id: 'transit:stops', title: 'Public transport stops & stations', kind: 'static-geo', geometry: 'point', dataUrl: '/api/transit/stops',
        description: 'All TransLink bus stops, train stations, ferry terminals and tram stops (GTFS), with the routes serving each stop. Click a stop for live departures.',
        featureCount: S?.stops.length, color: '#555555', updated, tags: ['gtfs', 'stops'],
        fields: [{ name: 'name', label: 'Name' }, { name: 'code', label: 'Stop code' }, { name: 'routes', label: 'Routes' }, { name: 'mode', label: 'Mode' }],
      },
      {
        ...base, id: 'transit:network', title: 'Public transport route network', kind: 'static-geo', geometry: 'line', dataUrl: '/api/transit/network',
        description: 'Route lines for every TransLink bus, rail, ferry and tram route (GTFS shapes), coloured by route.', featureCount: S?.network.features.length, color: '#E463A4', updated,
        tags: ['gtfs', 'routes'], fields: [{ name: 'shortName', label: 'Route' }, { name: 'longName', label: 'Name' }, { name: 'mode', label: 'Mode' }],
      },
      {
        ...base, id: 'transit:network-rail', title: 'Rail, ferry & tram lines', kind: 'static-geo', geometry: 'line', dataUrl: '/api/transit/network?mode=rail,ferry,tram',
        description: 'The high-frequency fixed network: Queensland Rail City lines, CityCat/ferry routes and the Gold Coast G:link tram.', color: '#2C7FB8', updated,
        tags: ['gtfs', 'routes'], fields: [{ name: 'shortName', label: 'Route' }, { name: 'longName', label: 'Name' }, { name: 'mode', label: 'Mode' }],
      },
      {
        ...base, id: 'transit:alerts', title: 'Service alerts', kind: 'table', geometry: 'none', recordsUrl: '/api/transit/alerts/records', featureCount: state.alerts.length,
        description: 'Current TransLink service alerts and disruptions (GTFS-RT alerts).', tags: ['realtime', 'alerts'],
        fields: [{ name: 'header', label: 'Alert' }, { name: 'effect', label: 'Effect' }, { name: 'routes', label: 'Routes' }, { name: 'active', label: 'Active now' }],
      },
    ];
  },

  routes(app) {
    app.get('/api/transit/vehicles', async (req, reply) => {
      const q = req.query as { mode?: string; route?: string };
      const modes = modeList(q.mode);
      if (!modes && !q.route) return sendJson(req, reply, state.allJson, state.allGz);
      const route = q.route ? routeFor(S, q.route) : undefined;
      const routeIds = q.route ? new Set([q.route, ...(route ? [route.routeId] : [])]) : null;
      const feats = state.vehicles.filter((f) => {
        const p = f.properties;
        return (!modes || modes.has(p.mode)) && (!routeIds || routeIds.has(p.routeId ?? '') || p.routeShortName === q.route);
      });
      return sendJson(req, reply, vehiclesJson(feats));
    });

    app.get('/api/transit/vehicles/:id', async (req, reply) => {
      const f = state.byId.get((req.params as { id: string }).id);
      if (!f) return reply.code(404).send({ error: 'vehicle not found' });
      return vehicleDetail(S, f);
    });

    app.get('/api/transit/routes', async (req, reply) => {
      if (needStatic(reply)) return;
      const counts = new Map<string, number>();
      for (const f of state.vehicles) if (f.properties.routeId) counts.set(f.properties.routeId, (counts.get(f.properties.routeId) ?? 0) + 1);
      const modes = modeList((req.query as { mode?: string }).mode);
      return S!.routes
        .filter((r) => !modes || modes.has(r.mode))
        .map((r) => ({ routeId: r.routeId, shortName: r.shortName, longName: r.longName, mode: r.mode, color: r.color, textColor: r.textColor, url: r.url, vehicleCount: counts.get(r.routeId) ?? 0 }))
        .sort((a, b) => a.mode.localeCompare(b.mode) || a.shortName.localeCompare(b.shortName, 'en', { numeric: true }));
    });

    app.get('/api/transit/routes/:routeId/shape', async (req, reply) => {
      if (needStatic(reply)) return;
      const { routeId } = req.params as { routeId: string };
      const r = routeFor(S, routeId) ?? S!.routes.find((x) => x.shortName === routeId);
      if (!r) return reply.code(404).send({ error: 'route not found' });
      const dir = (req.query as { direction?: string }).direction;
      return routeShapes(S!, r.routeId, dir === undefined ? undefined : Number(dir));
    });

    app.get('/api/transit/network', async (req, reply) => {
      if (needStatic(reply)) return;
      const modes = modeList((req.query as { mode?: string }).mode);
      if (!modes) return sendJson(req, reply, '', S!.networkGz, 3600); // precompressed; gunzipped on the fly for non-gzip clients
      const c = cachedFc(`net:${[...modes].sort()}`, () => ({ type: 'FeatureCollection', features: S!.network.features.filter((f: any) => modes.has(f.properties.mode)) }));
      return sendJson(req, reply, c.json, c.gz, 3600);
    });

    app.get('/api/transit/stops', async (req, reply) => {
      if (needStatic(reply)) return;
      const modes = modeList((req.query as { mode?: string }).mode);
      if (!modes) return sendJson(req, reply, '', S!.stopsGz, 3600);
      const c = cachedFc(`stops:${[...modes].sort()}`, () => {
        const fc = JSON.parse(zlib.gunzipSync(S!.stopsGz).toString('utf8'));
        return { type: 'FeatureCollection', features: fc.features.filter((f: any) => (f.properties.modes as TransitMode[]).some((m) => modes.has(m))) };
      });
      return sendJson(req, reply, c.json, c.gz, 3600);
    });

    app.get('/api/transit/stops/:stopId/departures', async (req, reply) => {
      if (needStatic(reply)) return;
      const { stopId } = req.params as { stopId: string };
      const q = req.query as { limit?: string; minutes?: string };
      const si = S!.stopIdx.get(stopId) ?? S!.stops.findIndex((s) => s.code === stopId);
      if (si === undefined || si < 0) return reply.code(404).send({ error: 'stop not found' });
      const s = S!.stops[si];
      const limit = Math.min(Number(q.limit) || 20, 100), minutes = Math.min(Number(q.minutes) || 90, 360);
      return {
        stop: { stopId: s.stopId, name: s.name, code: s.code, lon: s.lon, lat: s.lat, modes: s.modes, parentStation: s.parentStation },
        departures: departures(S!, si, limit, minutes * 60),
        alerts: state.alerts.filter((a) => a.stopIds.includes(s.stopId)).map((a) => ({ id: a.id, header: a.header, effect: a.effect })),
      };
    });

    app.get('/api/transit/alerts', async (req) => {
      const { route, stop, active } = req.query as { route?: string; stop?: string; active?: string };
      const r = route ? routeFor(S, route)?.routeId ?? route : undefined;
      return state.alerts.filter((a) => (!r || a.routeIds.includes(r)) && (!stop || a.stopIds.includes(stop)) && (active === undefined || a.active));
    });

    app.get('/api/transit/alerts/records', async (req) => {
      const { limit = '100', offset = '0', q } = req.query as { limit?: string; offset?: string; q?: string };
      const ql = q?.toLowerCase();
      const rows = state.alerts
        .filter((a) => !ql || `${a.header} ${a.description}`.toLowerCase().includes(ql))
        .map((a) => ({
          id: a.id, header: a.header, effect: a.effect, cause: a.cause, active: a.active, url: a.url, description: a.description,
          routes: a.routeIds.map((id) => routeFor(S, id)?.shortName ?? id).join(', '),
          start: a.activePeriods[0]?.start ? new Date(a.activePeriods[0].start * 1000).toISOString() : null,
        }));
      return {
        total: rows.length, rows: rows.slice(Number(offset), Number(offset) + Number(limit)),
        fields: [{ name: 'header', label: 'Alert' }, { name: 'effect', label: 'Effect' }, { name: 'cause', label: 'Cause' }, { name: 'routes', label: 'Routes' }, { name: 'active', label: 'Active now', type: 'boolean' }, { name: 'start', label: 'Starts', type: 'date' }, { name: 'description', label: 'Details' }, { name: 'url', label: 'Link' }],
      };
    });

    app.get('/api/transit/stats', async () => ({ ...stats(), static: S ? { builtAt: S.meta.builtAt, feedStart: S.meta.feedStart, feedEnd: S.meta.feedEnd, ...S.meta.counts } : null }));
  },
};
