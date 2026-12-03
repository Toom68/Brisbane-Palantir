// DEV-ONLY stand-in for /api/fusion/* while the fusion provider is being built.
// Assembled from the other live endpoints (transit, feeds) so the UI can be exercised with real-looking data.
// Never bundled into production (imported only behind import.meta.env.DEV).
import type { Feature, FeatureCollection, Geometry, Point } from 'geojson';
import { api, getJson, HttpError } from '../api.ts';
import { representativePoint, distanceM, bboxOf } from '../map/geo.ts';
import { pointInPolygon } from '../map/geo.ts';
import type { AreaReport, Dossier, EntityLink, EntityRef, EntityType, IntelEvent, RouteInfo, Severity, SitRep, StopProps } from '../types.ts';

type FC = FeatureCollection<Geometry | null, Record<string, unknown>>;
const now = () => Math.floor(Date.now() / 1000);

const memo = new Map<string, { t: number; p: Promise<unknown> }>();
function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const c = memo.get(key);
  if (c && Date.now() - c.t < ttl) return c.p as Promise<T>;
  const p = fn().catch((e) => {
    memo.delete(key);
    throw e;
  });
  memo.set(key, { t: Date.now(), p });
  return p;
}

const feed = (id: string) => cached(`feed:${id}`, 60_000, () => getJson<FC>(`/api/feeds/${id}`).catch(() => ({ type: 'FeatureCollection', features: [] }) as FC));
const stops = () => cached('stops', 600_000, () => api.stops());
const routes = () => cached('routes', 120_000, () => api.routes().catch(() => [] as RouteInfo[]));
const vehicles = () => cached('veh', 10_000, () => api.vehicles().catch(() => ({ type: 'FeatureCollection', features: [] }) as unknown as Awaited<ReturnType<typeof api.vehicles>>));
const alerts = () => cached('alerts', 60_000, () => api.alerts().catch(() => []));

interface Source {
  feed: string;
  type: EntityType;
  category: IntelEvent['category'];
  sev: (p: Record<string, unknown>) => Severity;
  source: string;
}
const SOURCES: Source[] = [
  { feed: 'traffic-crashes', type: 'incident', category: 'traffic', sev: () => 'high', source: 'QLDTraffic' },
  { feed: 'traffic-hazards', type: 'incident', category: 'traffic', sev: () => 'medium', source: 'QLDTraffic' },
  { feed: 'traffic-flooding', type: 'incident', category: 'hazard', sev: () => 'high', source: 'QLDTraffic' },
  { feed: 'traffic-congestion', type: 'incident', category: 'traffic', sev: () => 'medium', source: 'QLDTraffic' },
  { feed: 'traffic-roadworks', type: 'incident', category: 'traffic', sev: () => 'low', source: 'QLDTraffic' },
  { feed: 'traffic-special-events', type: 'incident', category: 'traffic', sev: () => 'info', source: 'QLDTraffic' },
  {
    feed: 'power-outages',
    type: 'outage',
    category: 'utilities',
    sev: (p) => (Number(String(p.title).match(/\((\d+) customers/)?.[1] ?? 0) > 500 ? 'high' : 'medium'),
    source: 'Energex',
  },
  {
    feed: 'bushfires',
    type: 'fire',
    category: 'hazard',
    sev: (p) => (/emergency/i.test(String(p.warning_level)) ? 'critical' : /watch/i.test(String(p.warning_level)) ? 'high' : /advice/i.test(String(p.warning_level)) ? 'medium' : 'low'),
    source: 'QFD',
  },
  { feed: 'weather-warnings', type: 'warning', category: 'weather', sev: (p) => (p.south_east ? 'high' : 'low'), source: 'BoM' },
];

function stableTime(id: string, p: Record<string, unknown>): number {
  for (const k of ['start', 'started', 'created', 'issued', 'published', 'last_updated', 'updated']) {
    const v = p[k];
    if (typeof v === 'string') {
      const t = Date.parse(v);
      if (!Number.isNaN(t) && t < Date.now() + 3600_000) return Math.floor(t / 1000);
    }
  }
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return now() - (Math.abs(h) % 86_000);
}

interface Item {
  ref: EntityRef;
  props: Record<string, unknown>;
  event?: IntelEvent;
}

async function items(): Promise<Item[]> {
  return cached('items', 30_000, async () => {
    const out: Item[] = [];
    await Promise.all(
      SOURCES.map(async (s) => {
        const fc = await feed(s.feed);
        fc.features.forEach((f, i) => {
          const p = (f.properties ?? {}) as Record<string, unknown>;
          const id = String(f.id ?? p.id ?? i);
          const pt = representativePoint(f.geometry as Geometry | null);
          const ref: EntityRef = { type: s.type, id, title: String(p.title ?? s.feed), subtitle: s.source, lon: pt?.[0], lat: pt?.[1], layerId: `live:${s.feed}` };
          const ev: IntelEvent = {
            id: `${s.feed}:${id}`,
            time: stableTime(id, p),
            category: s.category,
            severity: s.sev(p),
            title: String(p.title ?? s.feed),
            detail: String(p.description ?? p.call_to_action ?? p.advice ?? p.locality ?? '').slice(0, 300) || undefined,
            lon: pt?.[0],
            lat: pt?.[1],
            entity: ref,
            source: s.source,
          };
          out.push({ ref, props: p, event: ev });
        });
      }),
    );
    const cams = await feed('traffic-cameras');
    for (const f of cams.features) {
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const pt = representativePoint(f.geometry as Geometry | null);
      out.push({ ref: { type: 'camera', id: String(f.id ?? p.id), title: String(p.title), subtitle: String(p.locality ?? 'Traffic camera'), lon: pt?.[0], lat: pt?.[1], layerId: 'live:traffic-cameras' }, props: p });
    }
    const air = await feed('aircraft');
    for (const f of air.features) {
      const p = (f.properties ?? {}) as Record<string, unknown>;
      const pt = representativePoint(f.geometry as Geometry | null);
      out.push({ ref: { type: 'aircraft', id: String(f.id ?? p.icao24), title: String(p.callsign ?? p.title ?? f.id), subtitle: `${p.type ?? ''} ${p.altitude_ft ?? ''} ft`, lon: pt?.[0], lat: pt?.[1], layerId: 'live:aircraft' }, props: p });
    }
    for (const a of await alerts()) {
      const sev: Severity = /NO_SERVICE/.test(a.effect ?? '') ? 'high' : /DETOUR|REDUCED|SIGNIFICANT/.test(a.effect ?? '') ? 'medium' : 'low';
      const ev: IntelEvent = {
        id: `alert:${a.id}`,
        time: stableTime(`alert:${a.id}`, { start: String((a.activePeriods?.[0]?.start as number) * 1000 || '') }),
        category: 'transit',
        severity: sev,
        title: a.header ?? 'Service alert',
        detail: a.description?.slice(0, 300),
        source: 'TransLink',
        entity: a.routeIds?.[0] ? { type: 'route', id: a.routeIds[0], title: `Route ${a.routeIds[0]}` } : undefined,
      };
      out.push({ ref: ev.entity ?? { type: 'route', id: '?', title: '' }, props: {}, event: ev });
    }
    return out;
  });
}

export async function events(p: { since?: number; limit?: number; category?: string }) {
  const all = (await items()).map((i) => i.event).filter((e): e is IntelEvent => !!e);
  let list = all.filter((e) => (!p.since || e.time >= p.since) && (!p.category || e.category === p.category));
  list.sort((a, b) => b.time - a.time);
  if (p.limit) list = list.slice(0, p.limit);
  return { events: list, generated: now() };
}

export async function brief(): Promise<SitRep> {
  const [ev, stats, feeds] = await Promise.all([events({}), api.stats().catch(() => null), api.feeds().catch(() => ({ feeds: [] }))]);
  const crit = ev.events.filter((e) => e.severity === 'critical' || e.severity === 'high');
  const status: Severity = ev.events.some((e) => e.severity === 'critical') ? 'critical' : crit.length > 5 ? 'high' : crit.length ? 'medium' : 'low';
  const trend = (base: number, spread: number) => Array.from({ length: 24 }, (_, i) => Math.max(0, Math.round(base + Math.sin(i / 3) * spread + ((i * 7) % 5) - 2)));
  const ok = feeds.feeds.filter((f) => f.ok !== false).length;
  return {
    generated: now(),
    headline: `${crit.length} high-priority events across SEQ; transit on-time ${stats?.onTimePct?.toFixed(1) ?? '—'}% with ${stats?.vehicles?.total ?? 0} vehicles tracked.`,
    status,
    metrics: [
      { label: 'Vehicles tracked', value: stats?.vehicles?.total ?? 0, trend: trend(stats?.vehicles?.total ?? 900, 120) },
      { label: 'On-time', value: Number(stats?.onTimePct?.toFixed(1) ?? 0), unit: '%', severity: (stats?.onTimePct ?? 100) < 70 ? 'high' : 'low', trend: trend(stats?.onTimePct ?? 70, 6) },
      { label: 'Active events', value: ev.events.length, trend: trend(ev.events.length, 8) },
      { label: 'High / critical', value: crit.length, severity: crit.length ? 'high' : 'info', trend: trend(crit.length, 3) },
      { label: 'Service alerts', value: stats?.alerts ?? 0, trend: trend(stats?.alerts ?? 40, 5) },
      { label: 'Feeds healthy', value: `${ok}/${feeds.feeds.length}`, severity: ok === feeds.feeds.length ? 'low' : 'medium' },
    ],
    sections: [
      {
        title: 'Hazards & emergencies',
        severity: maxSev(ev.events.filter((e) => e.category === 'hazard')),
        items: ev.events.filter((e) => e.category === 'hazard').slice(0, 6).map((e) => ({ text: e.title, entity: e.entity, severity: e.severity })),
      },
      {
        title: 'Road network',
        severity: maxSev(ev.events.filter((e) => e.category === 'traffic')),
        items: ev.events.filter((e) => e.category === 'traffic' && e.severity !== 'info').slice(0, 6).map((e) => ({ text: e.title, entity: e.entity, severity: e.severity })),
      },
      {
        title: 'Public transport',
        items: ev.events.filter((e) => e.category === 'transit').slice(0, 6).map((e) => ({ text: e.title, entity: e.entity, severity: e.severity })),
      },
      {
        title: 'Utilities',
        items: ev.events.filter((e) => e.category === 'utilities').slice(0, 6).map((e) => ({ text: e.title, entity: e.entity, severity: e.severity })),
      },
    ],
    topEvents: [...ev.events].sort((a, b) => rank(b.severity) - rank(a.severity) || b.time - a.time).slice(0, 8),
  };
}

const rank = (s: Severity) => ({ critical: 4, high: 3, medium: 2, low: 1, info: 0 })[s];
const maxSev = (l: IntelEvent[]): Severity | undefined => l.reduce<Severity | undefined>((m, e) => (!m || rank(e.severity) > rank(m) ? e.severity : m), undefined);

function stopRef(f: Feature<Point, StopProps>): EntityRef {
  const [lon, lat] = f.geometry.coordinates;
  return { type: 'stop', id: f.properties.stopId, title: f.properties.name ?? f.properties.stopId, subtitle: `Stop ${f.properties.code ?? ''}`, lon, lat, layerId: 'transit:stops' };
}

export async function search(q: string, limit: number) {
  const ql = q.toLowerCase().trim();
  const results: (EntityRef & { score: number })[] = [];
  if (!ql) return { results };
  const score = (t: string) => {
    const s = t.toLowerCase();
    const i = s.indexOf(ql);
    return i < 0 ? 0 : i === 0 ? 100 - s.length / 10 : 50 - s.length / 10;
  };
  for (const r of await routes()) {
    const s = Math.max(r.shortName?.toLowerCase() === ql ? 200 : 0, score(`${r.shortName} ${r.longName}`));
    if (s) results.push({ type: 'route', id: r.routeId, title: `${r.shortName} ${r.longName ?? ''}`.trim(), subtitle: `${r.mode} route · ${r.vehicleCount ?? 0} live`, score: s + 20 });
  }
  const st = await stops();
  for (const f of st.features) {
    const s = score(f.properties.name ?? '');
    if (s) results.push({ ...stopRef(f), score: s });
  }
  const vs = await vehicles();
  for (const f of vs.features) {
    const p = f.properties;
    if ((p.label ?? '').toLowerCase() === ql || p.id.toLowerCase() === ql)
      results.push({ type: 'vehicle', id: p.id, title: `${p.routeShortName ?? ''} → ${p.headsign ?? ''}`, subtitle: `#${p.label ?? p.id}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], score: 300 });
  }
  for (const it of await items()) {
    if (!it.ref.title) continue;
    const s = score(it.ref.title);
    if (s) results.push({ ...it.ref, score: s - 5 });
  }
  results.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  return { results: results.filter((r) => !seen.has(r.type + r.id) && seen.add(r.type + r.id)).slice(0, limit) };
}

async function nearby(lon: number, lat: number, r: number, exclude?: string): Promise<EntityLink[]> {
  const links: EntityLink[] = [];
  const st = await stops();
  for (const f of st.features) {
    const d = distanceM([lon, lat], f.geometry.coordinates as [number, number]);
    if (d <= r && f.properties.stopId !== exclude) links.push({ rel: 'near', entity: stopRef(f), distanceM: Math.round(d) });
  }
  for (const it of await items()) {
    if (it.ref.lon == null || it.ref.id === exclude) continue;
    const d = distanceM([lon, lat], [it.ref.lon, it.ref.lat!]);
    if (d <= r * 2.5) links.push({ rel: it.ref.type === 'camera' ? 'observed-by' : 'near', entity: it.ref, distanceM: Math.round(d) });
  }
  const vs = await vehicles();
  for (const f of vs.features) {
    const d = distanceM([lon, lat], f.geometry.coordinates as [number, number]);
    if (d <= r) links.push({ rel: 'nearby-vehicle', entity: { type: 'vehicle', id: f.properties.id, title: `${f.properties.routeShortName} → ${f.properties.headsign ?? ''}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }, distanceM: Math.round(d) });
  }
  return links.sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0)).slice(0, 60);
}

async function nearEvents(lon: number, lat: number, r: number) {
  const ev = await events({});
  return ev.events.filter((e) => e.lon != null && distanceM([lon, lat], [e.lon, e.lat!]) <= r).slice(0, 20);
}

export async function entity(type: EntityType, id: string): Promise<Dossier> {
  const t = now();
  if (type === 'vehicle') {
    const d = await api.vehicle(id);
    const v = d.vehicle && 'properties' in d.vehicle ? d.vehicle.properties : (d.vehicle as Record<string, unknown> | null);
    const g = d.vehicle && 'geometry' in d.vehicle ? d.vehicle.geometry.coordinates : null;
    if (!v) throw new HttpError(404, 'not found');
    const vp = v as Record<string, unknown>;
    const ref: EntityRef = { type, id, title: `${vp.routeShortName ?? ''} → ${vp.headsign ?? ''}`, subtitle: `${vp.mode} #${vp.label ?? id}`, lon: g?.[0], lat: g?.[1], layerId: 'transit:vehicles' };
    const links: EntityLink[] = [];
    if (vp.routeId) links.push({ rel: 'operates-on', entity: { type: 'route', id: String(vp.routeId), title: `Route ${vp.routeShortName}`, subtitle: String(vp.routeLongName ?? '') } });
    for (const u of (d.upcoming ?? []).slice(0, 8)) links.push({ rel: 'next-stop', entity: { type: 'stop', id: u.stopId, title: u.stopName ?? u.stopId, lon: u.lon, lat: u.lat } });
    if (g) links.push(...(await nearby(g[0], g[1], 300)).filter((l) => l.entity.type !== 'stop' && l.entity.id !== id));
    return {
      entity: ref,
      properties: { Route: vp.routeShortName, Destination: vp.headsign, Mode: vp.mode, Vehicle: vp.label, Trip: vp.tripId, Occupancy: vp.occupancy },
      metrics: [
        { label: 'Delay', value: Math.round(Number(vp.delaySeconds ?? 0) / 60), unit: 'min', severity: Number(vp.delaySeconds) > 300 ? 'high' : 'low' },
        { label: 'Speed', value: Math.round(Number(vp.speed ?? 0) * 3.6), unit: 'km/h' },
      ],
      links,
      events: (await events({})).events.filter((e) => e.entity?.type === 'route' && e.entity.id === vp.routeId).slice(0, 10),
      updated: t,
    };
  }
  if (type === 'stop') {
    const st = await stops();
    const f = st.features.find((x) => x.properties.stopId === id);
    if (!f) throw new HttpError(404, 'not found');
    const ref = stopRef(f);
    const rs = await routes();
    const served = String((f.properties as unknown as Record<string, unknown>).routes ?? '').split(/,\s*/).filter(Boolean);
    const links: EntityLink[] = served
      .map((sn) => rs.find((r) => r.shortName === sn))
      .filter((r): r is RouteInfo => !!r)
      .map((r) => ({ rel: 'served-by', entity: { type: 'route' as const, id: r.routeId, title: `${r.shortName} ${r.longName ?? ''}`, subtitle: r.mode } }));
    links.push(...(await nearby(ref.lon!, ref.lat!, 350, id)));
    return {
      entity: ref,
      properties: { ...f.properties, lon: ref.lon, lat: ref.lat },
      metrics: [{ label: 'Routes', value: served.length }, { label: 'Nearby events', value: (await nearEvents(ref.lon!, ref.lat!, 1000)).length }],
      links,
      events: await nearEvents(ref.lon!, ref.lat!, 1000),
      updated: t,
    };
  }
  if (type === 'route') {
    const r = (await routes()).find((x) => x.routeId === id);
    if (!r) throw new HttpError(404, 'not found');
    const vs = await vehicles();
    const links: EntityLink[] = vs.features
      .filter((f) => f.properties.routeId === id)
      .map((f) => ({ rel: 'operated-by', entity: { type: 'vehicle' as const, id: f.properties.id, title: `${f.properties.routeShortName} → ${f.properties.headsign ?? ''}`, subtitle: `#${f.properties.label ?? ''}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] } }));
    return {
      entity: { type, id, title: `${r.shortName} ${r.longName ?? ''}`, subtitle: `${r.mode} route` },
      properties: { 'Short name': r.shortName, 'Long name': r.longName, Mode: r.mode, Colour: r.color },
      metrics: [{ label: 'Vehicles live', value: links.length }],
      links,
      events: (await events({})).events.filter((e) => e.entity?.type === 'route' && e.entity.id === id),
      updated: t,
    };
  }
  const it = (await items()).find((x) => x.ref.type === type && x.ref.id === id);
  if (!it) throw new HttpError(404, 'not found');
  const links = it.ref.lon != null ? await nearby(it.ref.lon, it.ref.lat!, 500, id) : [];
  return {
    entity: it.ref,
    properties: it.props,
    metrics: it.event ? [{ label: 'Severity', value: it.event.severity.toUpperCase(), severity: it.event.severity }] : undefined,
    links,
    events: it.event ? [it.event] : [],
    updated: t,
  };
}

export async function place(lon: number, lat: number, radius: number): Promise<Dossier> {
  const links = await nearby(lon, lat, radius);
  const ev = await nearEvents(lon, lat, radius * 2);
  const counts: Record<string, number> = {};
  for (const l of links) counts[l.entity.type] = (counts[l.entity.type] ?? 0) + 1;
  return {
    entity: { type: 'place', id: `${lon.toFixed(5)},${lat.toFixed(5)}`, title: `Location ${lat.toFixed(4)}, ${lon.toFixed(4)}`, subtitle: `Within ${radius} m`, lon, lat },
    properties: { Latitude: lat, Longitude: lon, Radius: `${radius} m` },
    metrics: Object.entries(counts).map(([k, v]) => ({ label: k, value: v })),
    links,
    events: ev,
    updated: now(),
  };
}

export async function area(body: { polygon: [number, number][] } | { bbox: [number, number, number, number] }): Promise<AreaReport> {
  const poly: [number, number][] =
    'polygon' in body
      ? body.polygon
      : [
          [body.bbox[0], body.bbox[1]],
          [body.bbox[2], body.bbox[1]],
          [body.bbox[2], body.bbox[3]],
          [body.bbox[0], body.bbox[3]],
          [body.bbox[0], body.bbox[1]],
        ];
  const inside = (lon?: number, lat?: number) => lon != null && lat != null && pointInPolygon([lon, lat], poly);
  const ents: EntityRef[] = [];
  const st = await stops();
  for (const f of st.features) if (inside(...(f.geometry.coordinates as [number, number]))) ents.push(stopRef(f));
  const vs = await vehicles();
  for (const f of vs.features)
    if (inside(f.geometry.coordinates[0], f.geometry.coordinates[1]))
      ents.push({ type: 'vehicle', id: f.properties.id, title: `${f.properties.routeShortName} → ${f.properties.headsign ?? ''}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] });
  for (const it of await items()) if (inside(it.ref.lon, it.ref.lat)) ents.push(it.ref);
  const counts: Record<string, number> = {};
  for (const e of ents) counts[e.type] = (counts[e.type] ?? 0) + 1;
  const ev = (await events({})).events.filter((e) => inside(e.lon, e.lat));
  const b = bboxOf({ type: 'Polygon', coordinates: [poly] });
  const areaKm2 = b ? (distanceM([b[0], b[1]], [b[2], b[1]]) * distanceM([b[0], b[1]], [b[0], b[3]])) / 1e6 : 0;
  const order: EntityType[] = ['incident', 'fire', 'outage', 'camera', 'vehicle', 'aircraft', 'stop'];
  ents.sort((a, z) => order.indexOf(a.type) - order.indexOf(z.type));
  return {
    geometry: { type: 'Polygon', coordinates: [poly] },
    suburbs: [],
    metrics: [
      { label: 'Area (bbox)', value: areaKm2.toFixed(2), unit: 'km²' },
      { label: 'Entities', value: ents.length },
      { label: 'Events', value: ev.length, severity: maxSev(ev) },
    ],
    counts,
    entities: ents.slice(0, 200),
    events: ev,
    updated: now(),
  };
}
