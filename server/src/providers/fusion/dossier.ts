// Entity dossiers ("the ontology"): properties, metrics, typed links to other entities, related events.
// GET /api/fusion/entity/:type/:id → Dossier (+ optional `geometry` for the map highlight).
import type { Dossier, EntityLink, EntityRef, Severity } from '../../../../shared/types.ts';
import { type Geometry, type MultiPoly, around, bboxOf, decimate, dist, distToGeom, inBox, inMulti, repPoint, round6, roundGeom, toMulti } from './geo.ts';
import {
  type Division, G, type Route, type SA2, type Stop, type Suburb, assetLabel, assetRef, divisionRef, modeLabel, nearestSuburb, routeRef, sa2Ref, slug, stopRef, suburbRef, wikiRef,
} from './gazetteer.ts';
import { type Rows, type Metric, assetCounts, dedupeLinks, flatProps, fmtN, hubUrl, locatedIn, nearLinks, overlayCounts, refKey } from './context.ts';
import { type FEvent, queryEvents, sevRank } from './events.ts';
import { routeSeries } from './brief.ts';
import { L, type LiveEnt, type Warning, fmtDelay, key, liveRef, transitState, vehicleById, vehicleGrid, vehicleRef } from './live.ts';
import { arcgis, cached, featuresOnce } from './sources.ts';

// Contract extension: optional geometry for highlighting the entity on the map.
export type FDossier = Dossier & { geometry?: Geometry };
export class NotFound extends Error {}

const nowS = () => Math.floor(Date.now() / 1000);
const sevOfDelay = (d?: number | null): Severity => (d == null ? 'info' : d >= 1200 ? 'high' : d >= 600 ? 'medium' : d >= 300 ? 'low' : 'info');
const hhmm = (t: number) => new Date(t * 1000).toLocaleTimeString('en-AU', { timeZone: 'Australia/Brisbane', hour: '2-digit', minute: '2-digit', hour12: false });
const mins = (t: number) => { const m = Math.round((t - nowS()) / 60); return m <= 0 ? 'now' : `${m} min`; };
const evs = (q: Parameters<typeof queryEvents>[0], limit = 25): FEvent[] => queryEvents({ ...q, sort: 'time', limit: 200 }).sort((a, b) => Number(!!b.active) - Number(!!a.active) || b.time - a.time).slice(0, limit);
const lineGeom = (coords: number[][], max = 600): Geometry => ({ type: 'LineString', coordinates: decimate(coords as any, max).map(([x, y]) => [round6(x), round6(y)]) });
const polyGeom = (m: MultiPoly): Geometry => ({ type: 'MultiPolygon', coordinates: roundGeom(m, 500) });
const warnRef = (w: Warning): EntityRef => ({ type: 'warning', id: w.id, title: w.title, subtitle: w.kind === 'transit' ? `TransLink alert · ${String(w.props.effect ?? '').replace(/_/g, ' ').toLowerCase()}` : `BoM ${w.props.warning_type ?? 'warning'}` });

// ---------------------------------------------------------------- vehicle
async function vehicle(id: string): Promise<FDossier> {
  const f = vehicleById(id);
  if (!f) throw new NotFound(`vehicle ${id} not tracked`);
  const v = f.properties, [lon, lat] = f.geometry.coordinates;
  const detail = await cached<any>('transit:vehicle-detail', `/api/transit/vehicles/${encodeURIComponent(id)}`, 10_000, null).catch(() => null);
  // drop stops whose (predicted) time is already well past (vehicle laying over before its next trip, stale propagation)
  const upcoming: any[] = (detail?.upcoming ?? []).filter((u: any, i: number, a: any[]) => a.length === 1 || (u.arrivalTime ?? u.departureTime ?? Infinity) >= nowS() - 300);
  const route = v.routeId ? G.routeById.get(v.routeId) : undefined;
  const links: EntityLink[] = [];
  if (route) links.push({ rel: 'operates-on', entity: routeRef(route) });
  upcoming.slice(0, 8).forEach((u, i) => {
    const s = G.stopById.get(u.stopId);
    if (s) links.push({ rel: i === 0 ? (v.currentStatus === 'STOPPED_AT' ? 'current-stop' : 'next-stop') : 'upcoming-stop', entity: { ...stopRef(s), subtitle: `${hhmm(u.arrivalTime ?? u.departureTime)} · ${fmtDelay(u.delaySeconds ?? undefined)}` }, distanceM: Math.round(dist(lon, lat, s.lon, s.lat)) });
  });
  // incidents on the path ahead: within 250 m of the next stops or of the remaining shape vertices
  const path: number[][] = upcoming.filter((u) => u.lon != null).slice(0, 25).map((u) => [u.lon, u.lat]);
  const shape: number[][] = detail?.shape?.geometry?.coordinates ?? [];
  const pts = [...path, ...decimate(shape as any, 150)];
  const onPath = new Map<string, { e: LiveEnt; d: number }>();
  for (const e of L.ents) {
    if (e.type !== 'incident' && e.type !== 'outage') continue;
    if (e.type === 'incident' && e.kind === 'roadworks' && !/closed|blocked/i.test(e.props.impact ?? '')) continue;
    for (const p of pts) {
      const d = dist(p[0], p[1], e.lon, e.lat);
      if (d < (e.type === 'outage' ? 400 : 250)) { onPath.set(e.id, { e, d: Math.round(dist(lon, lat, e.lon, e.lat)) }); break; }
    }
  }
  for (const { e, d } of [...onPath.values()].sort((a, b) => a.d - b.d).slice(0, 8)) links.push({ rel: 'on-path', entity: liveRef(e), distanceM: d });
  const alerts = L.warnings.filter((w) => w.kind === 'transit' && v.routeId && w.routeIds?.includes(v.routeId));
  for (const w of alerts) links.push({ rel: 'affected-by', entity: warnRef(w) });
  links.push(...locatedIn(lon, lat), ...nearLinks(lon, lat, { cameras: 1500, incidents: 1000, limit: 3 }));
  const delay = v.delaySeconds;
  const events = evs({ entity: { type: 'vehicle', id }, near: { lon, lat, m: 0 } }, 10);
  if (route) events.push(...evs({ entity: { type: 'route', id: route.routeId } }, 5));
  for (const { e } of onPath.values()) events.push(...evs({ entity: { type: e.type, id: e.id } }, 2));
  const remaining = upcoming.length;
  return {
    entity: vehicleRef(f),
    properties: flatProps({
      route: route ? `${route.shortName} ${route.longName}` : v.routeId, mode: modeLabel(v.mode), destination: v.headsign, vehicle: v.label, vehicleId: v.id, trip: v.tripId,
      status: v.currentStatus?.replace(/_/g, ' ').toLowerCase(), stop: v.stopName, delay: fmtDelay(delay), speedKmh: v.speed != null ? Math.round(v.speed * 3.6) : undefined,
      bearing: v.bearing, occupancy: v.occupancy?.replace(/_/g, ' ').toLowerCase(), tripStart: v.startTime, positionAge: `${Math.max(0, nowS() - v.timestamp)} s`,
    }),
    metrics: [
      { label: 'Delay', value: delay == null ? '–' : Math.round(delay / 60), unit: 'min', severity: sevOfDelay(delay) },
      { label: 'Speed', value: v.speed != null ? Math.round(v.speed * 3.6) : '–', unit: 'km/h' },
      { label: 'Stops remaining', value: remaining },
      { label: 'Incidents on path', value: onPath.size, severity: onPath.size ? 'low' : 'info' },
      { label: 'Route alerts', value: alerts.length, severity: alerts.length ? 'low' : 'info' },
    ],
    links: dedupeLinks(links),
    events: uniqEvents(events).slice(0, 20),
    sections: upcoming.length ? [{ title: 'Upcoming stops', rows: upcoming.slice(0, 15).map((u) => ({ label: u.stopName, value: `${hhmm(u.arrivalTime ?? u.departureTime)}${u.delaySeconds != null ? ` (${fmtDelay(u.delaySeconds)})` : ''}${u.skipped ? ' · skipped' : ''}` })) }] : undefined,
    geometry: shape.length ? lineGeom(shape) : undefined,
    updated: transitState.feedTimestamp || nowS(),
  };
}
const uniqEvents = (e: FEvent[]) => { const s = new Set<string>(); return e.filter((x) => !s.has(x.id) && !!s.add(x.id)).sort((a, b) => Number(!!b.active) - Number(!!a.active) || sevRank(b.severity) - sevRank(a.severity) || b.time - a.time); };

// ---------------------------------------------------------------- route
function findRoute(id: string): Route | undefined {
  return G.routeById.get(id) ?? G.routeByShort.get(id) ?? G.routes.find((r) => r.routeId.split('-')[0] === id || r.shortName.toLowerCase() === id.toLowerCase());
}
async function route(id: string): Promise<FDossier> {
  const r = findRoute(id);
  if (!r) throw new NotFound(`route ${id} not found`);
  const vs = transitState.vehicles.filter((f) => f.properties.routeId === r.routeId);
  const delays = vs.map((f) => f.properties.delaySeconds).filter((d): d is number => typeof d === 'number' && Math.abs(d) < 3 * 3600);
  const onTime = delays.filter((d) => Math.abs(d) <= 180).length;
  const avg = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : null;
  const shape = await cached<any>('transit:route-shape', `/api/transit/routes/${encodeURIComponent(r.routeId)}/shape`, 3600_000, { features: [] });
  const lines: number[][][] = (shape.features ?? []).map((f: any) => f.geometry?.coordinates).filter(Boolean);
  // stops serving the route, ordered along the most-used shape (direction 0 first)
  const main = lines[0] ?? [];
  const along = (s: Stop) => { let bi = 0, bd = Infinity; for (let i = 0; i < main.length; i += 2) { const d = (main[i][0] - s.lon) ** 2 + (main[i][1] - s.lat) ** 2; if (d < bd) (bd = d), (bi = i); } return bi; };
  const stops = G.stops.filter((s) => !s.station && s.routes.includes(r.shortName));
  if (main.length) stops.sort((a, b) => along(a) - along(b));
  const links: EntityLink[] = [];
  for (const f of [...vs].sort((a, b) => (b.properties.delaySeconds ?? 0) - (a.properties.delaySeconds ?? 0)).slice(0, 40)) links.push({ rel: 'operated-by', entity: vehicleRef(f) });
  const alerts = L.warnings.filter((w) => w.kind === 'transit' && w.routeIds?.includes(r.routeId));
  for (const w of alerts) links.push({ rel: 'affected-by', entity: warnRef(w) });
  const stations = new Set<string>();
  for (const s of stops.slice(0, 120)) links.push({ rel: 'serves', entity: stopRef(s) });
  // stations (parent stops) for rail
  for (const s of G.stops) if (s.station && s.routes.includes(r.shortName) && !stations.has(s.id)) { stations.add(s.id); links.push({ rel: 'serves-station', entity: stopRef(s) }); }
  // incidents near the route line (sampled)
  const sampled = lines.flatMap((l) => decimate(l as any, 120));
  const near = new Map<string, LiveEnt>();
  for (const e of L.ents) if ((e.type === 'incident' && e.kind !== 'roadworks') || e.type === 'outage') for (const p of sampled) if (dist(p[0], p[1], e.lon, e.lat) < 200) { near.set(e.id, e); break; }
  for (const e of [...near.values()].slice(0, 10)) links.push({ rel: 'disrupted-by', entity: liveRef(e) });
  const trend = routeSeries.get(r.routeId) ?? [];
  const events = uniqEvents([...evs({ entity: { type: 'route', id: r.routeId } }, 10), ...vs.flatMap((f) => evs({ entity: { type: 'vehicle', id: f.properties.id } }, 2)), ...alerts.flatMap((w) => evs({ entity: { type: 'warning', id: w.id } }, 1)), ...[...near.values()].flatMap((e) => evs({ entity: { type: e.type, id: e.id } }, 1))]);
  const geometry: Geometry | undefined = lines.length ? { type: 'MultiLineString', coordinates: lines.slice(0, 4).map((l) => decimate(l as any, 400).map(([x, y]) => [round6(x), round6(y)])) } : undefined;
  return {
    entity: routeRef(r),
    properties: flatProps({ route: r.shortName, name: r.longName, mode: modeLabel(r.mode), routeId: r.routeId, colour: r.color, timetable: r.url, stops: stops.length, vehiclesNow: vs.length }),
    metrics: [
      { label: 'Vehicles now', value: vs.length },
      { label: 'On-time', value: delays.length ? Math.round((100 * onTime) / delays.length) : '–', unit: '%', severity: delays.length >= 3 && onTime / delays.length < 0.5 ? 'medium' : 'info' },
      { label: 'Average delay', value: avg == null ? '–' : Math.round(avg / 60), unit: 'min', severity: sevOfDelay(avg) },
      { label: 'Worst delay', value: delays.length ? Math.round(Math.max(...delays) / 60) : '–', unit: 'min', severity: sevOfDelay(delays.length ? Math.max(...delays) : null) },
      { label: 'Active alerts', value: alerts.filter((a) => a.active).length, severity: alerts.some((a) => a.active && a.props.effect === 'NO_SERVICE') ? 'high' : alerts.length ? 'low' : 'info' },
      { label: 'Stops', value: stops.length },
    ],
    links: dedupeLinks(links, 200),
    events: events.slice(0, 25),
    sections: [
      ...(vs.length ? [{ title: 'Vehicles on route', rows: [...vs].sort((a, b) => (b.properties.delaySeconds ?? 0) - (a.properties.delaySeconds ?? 0)).slice(0, 20).map((f) => ({ label: `${f.properties.label ?? f.properties.id} → ${f.properties.headsign ?? '?'}`, value: `${fmtDelay(f.properties.delaySeconds)}${f.properties.stopName ? ` · ${f.properties.stopName}` : ''}` })) }] : []),
      ...(trend.length ? [{ title: 'On-time trend (per minute, %)', rows: [{ label: 'Last samples', value: trend.slice(-20).join(' · ') }] }] : []),
      ...(alerts.length ? [{ title: 'Service alerts', rows: alerts.map((a) => ({ label: a.title, value: `${String(a.props.effect ?? '').replace(/_/g, ' ').toLowerCase()}${a.active ? '' : ' (upcoming)'}` })) }] : []),
    ],
    geometry,
    updated: transitState.feedTimestamp || nowS(),
  };
}

// ---------------------------------------------------------------- stop
async function stop(id: string): Promise<FDossier> {
  const s = G.stopById.get(id) ?? G.stops.find((x) => x.code === id);
  if (!s) throw new NotFound(`stop ${id} not found`);
  const dep = await cached<any>('transit:departures', `/api/transit/stops/${encodeURIComponent(s.id)}/departures?limit=30&minutes=90`, 20_000, null).catch(() => null);
  const deps: any[] = dep?.departures ?? [];
  const links: EntityLink[] = [];
  const served = new Map<string, Route>();
  for (const sn of s.routes) { const r = G.routeByShort.get(sn); if (r) served.set(r.routeId, r); }
  for (const d of deps) { const r = G.routeById.get(d.routeId); if (r) served.set(r.routeId, r); }
  for (const r of served.values()) links.push({ rel: 'served-by', entity: routeRef(r) });
  for (const d of deps.slice(0, 12)) {
    const f = d.vehicleId ? vehicleById(d.vehicleId) : undefined;
    if (f) links.push({ rel: 'arriving', entity: { ...vehicleRef(f), subtitle: `${d.routeShortName} → ${d.headsign} · departs ${hhmm(d.time)} (${fmtDelay(d.delaySeconds ?? undefined)})` }, distanceM: Math.round(dist(s.lon, s.lat, f.geometry.coordinates[0], f.geometry.coordinates[1])) });
  }
  const alerts = L.warnings.filter((w) => w.kind === 'transit' && (w.stopIds?.includes(s.id) || (dep?.alerts ?? []).some((a: any) => `transit-${a.id}` === w.id)));
  for (const w of alerts) links.push({ rel: 'affected-by', entity: warnRef(w) });
  links.push(...locatedIn(s.lon, s.lat));
  links.push(...nearLinks(s.lon, s.lat, { cameras: 1500, incidents: 1000, outages: 500, stops: 250, assets: 600, wiki: 400, limit: 4 }, s.id));
  const rt = deps.filter((d) => d.realtime && typeof d.delaySeconds === 'number');
  const avg = rt.length ? rt.reduce((a, d) => a + d.delaySeconds, 0) / rt.length : null;
  const in30 = deps.filter((d) => d.time - nowS() <= 1800).length;
  const events = uniqEvents([...evs({ entity: { type: 'stop', id: s.id }, near: { lon: s.lon, lat: s.lat, m: 600 } }, 15), ...alerts.flatMap((w) => evs({ entity: { type: 'warning', id: w.id } }, 1))]);
  return {
    entity: stopRef(s),
    properties: flatProps({ name: s.name, stopCode: s.code, stopId: s.id, type: s.station ? 'Station' : `${modeLabel(s.mode)} stop`, modes: s.modes.map(modeLabel).join(', '), zone: s.zone, routes: s.routes.join(', '), lon: s.lon, lat: s.lat }),
    metrics: [
      { label: 'Departures (30 min)', value: in30 },
      { label: 'Avg departure delay', value: avg == null ? '–' : Math.round(avg / 60), unit: 'min', severity: sevOfDelay(avg) },
      { label: 'Routes', value: served.size },
      { label: 'Alerts', value: alerts.length, severity: alerts.length ? 'low' : 'info' },
    ],
    links: dedupeLinks(links, 120),
    events: events.slice(0, 20),
    geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
    sections: deps.length ? [{ title: 'Next departures', rows: deps.slice(0, 15).map((d) => ({ label: `${d.routeShortName} → ${d.headsign}${d.platform ? ` (plat. ${d.platform})` : ''}`, value: `${hhmm(d.time)} · ${mins(d.time)}${d.realtime ? ` · ${fmtDelay(d.delaySeconds ?? undefined)}` : ' · scheduled'}${d.canceled ? ' · CANCELLED' : ''}` })) }] : [{ title: 'Next departures', rows: [{ label: 'No departures in the next 90 min', value: '' }] }],
    updated: nowS(),
  };
}

// ---------------------------------------------------------------- suburb
function findSuburb(id: string): Suburb | undefined {
  const k = slug(id);
  return G.suburbById.get(k) ?? G.suburbs.find((s) => slug(s.name) === k || s.code === id || s.id.startsWith(`${k}-`));
}
async function suburb(id: string): Promise<FDossier> {
  const s = findSuburb(id);
  if (!s) throw new NotFound(`suburb ${id} not found`);
  const inside = (lon: number, lat: number) => inBox(lon, lat, s.bbox) && inMulti(lon, lat, s.poly);
  const sa2 = s.sa2 ? G.sa2.get(s.sa2) : undefined;
  const div = s.division ? G.divisions.find((d) => d.id === s.division) : undefined;
  // live entities inside
  const vehicles: (typeof transitState.vehicles)[number][] = [];
  vehicleGrid().inBox(s.bbox, (v) => { if (inside(v.lon, v.lat)) vehicles.push(v.f); });
  const liveIn: LiveEnt[] = [];
  const nameRe = new RegExp(`(^|,\\s*)${s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s*,|$)`, 'i');
  for (const e of L.ents) if (inside(e.lon, e.lat) || (e.type === 'outage' && nameRe.test(String(e.props.suburbs ?? '')))) liveIn.push(e);
  const by = (t: string, k?: string) => liveIn.filter((e) => e.type === t && (!k || e.kind === k));
  const stops = G.stops.filter((x) => inBox(x.lon, x.lat, s.bbox) && inside(x.lon, x.lat));
  const assets = assetCounts(inside, s.bbox);
  const wiki: typeof G.wiki = [];
  G.wikiGrid.inBox(s.bbox, (w) => { if (inside(w.lon, w.lat)) wiki.push(w); });
  const delays = vehicles.map((f) => f.properties.delaySeconds).filter((d): d is number => typeof d === 'number' && Math.abs(d) < 10800);
  const avgDelay = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : null;
  const outCust = by('outage', 'outage').reduce((a, e) => a + (Number(e.props.customers_affected) || 0), 0);
  // flood / bushfire exposure (BCC City Plan overlays) — BCC suburbs only
  const overlays = s.bcc ? await overlayCounts(s.poly.slice(0, 3).map((p) => decimate(p[0], 120).map(([x, y]) => [round6(x), round6(y)]))) : [];

  const links: EntityLink[] = [];
  if (sa2) links.push({ rel: 'within-sa2', entity: sa2Ref(sa2) });
  if (div) links.push({ rel: 'policed-by', entity: divisionRef(div) });
  for (const n of G.suburbs) if (n !== s && n.bbox[0] <= s.bbox[2] && n.bbox[2] >= s.bbox[0] && n.bbox[1] <= s.bbox[3] && n.bbox[3] >= s.bbox[1] && sharesEdge(s, n)) links.push({ rel: 'adjacent-to', entity: suburbRef(n) });
  for (const e of [...by('incident'), ...by('outage'), ...by('fire')].sort((a, b) => (a.kind === 'roadworks' ? 1 : 0) - (b.kind === 'roadworks' ? 1 : 0)).slice(0, 20)) links.push({ rel: 'contains', entity: liveRef(e) });
  for (const e of by('camera').slice(0, 6)) links.push({ rel: 'observed-by', entity: liveRef(e) });
  for (const st of stops.filter((x) => x.station).slice(0, 10)) links.push({ rel: 'contains', entity: stopRef(st) });
  for (const a of assets.list.sort((a, b) => (a.kind === 'school' ? 1 : 0) - (b.kind === 'school' ? 1 : 0)).slice(0, 15)) links.push({ rel: 'contains', entity: assetRef(a) });
  for (const w of wiki.sort((a, b) => Number(b.heritage) - Number(a.heritage)).slice(0, 10)) links.push({ rel: 'contains', entity: wikiRef(w) });
  for (const f of [...vehicles].sort((a, b) => (b.properties.delaySeconds ?? 0) - (a.properties.delaySeconds ?? 0)).slice(0, 10)) links.push({ rel: 'vehicle-inside', entity: vehicleRef(f) });
  for (const st of stops.filter((x) => !x.station).slice(0, 10)) links.push({ rel: 'contains', entity: stopRef(st) });

  const crime = sa2?.crime;
  const crimeRows: Rows = crime ? ['assault', 'unlawful_entry', 'other_theft', 'property_damage', 'vehicle_theft', 'drug', 'fraud', 'robbery', 'weapons', 'good_order', 'traffic', 'other'].filter((k) => crime[k] != null).map((k) => ({ label: k.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), value: crime[k] })) : [];
  const events = uniqEvents([...evs({ poly: s.poly }, 25), ...liveIn.filter((e) => e.type === 'outage').flatMap((e) => evs({ entity: { type: 'outage', id: e.id } }, 1))]);
  return {
    entity: suburbRef(s),
    properties: flatProps({
      suburb: s.name, council: s.bcc ? 'Brisbane City Council' : sa2?.lga ? `${sa2.lga} (LGA)` : 'Greater Brisbane', salCode: s.code, areaKm2: Math.round(s.areaKm2 * 100) / 100,
      population2021: s.urp, seifaIrsadDecile: s.irsad, seifaIrsdDecile: s.irsd, sa2: sa2?.name, policeDivision: div?.name, lon: round6(s.c[0]), lat: round6(s.c[1]),
    }),
    metrics: [
      { label: 'Population (2021)', value: s.urp ?? '–' },
      { label: 'Vehicles inside now', value: vehicles.length },
      { label: 'Avg delay inside', value: avgDelay == null ? '–' : Math.round(avgDelay / 60), unit: 'min', severity: sevOfDelay(avgDelay) },
      { label: 'Incidents', value: by('incident').filter((e) => e.kind !== 'roadworks').length, severity: by('incident', 'crash').length ? 'medium' : 'info' },
      { label: 'Customers without power', value: outCust, severity: outCust >= 1000 ? 'high' : outCust >= 200 ? 'medium' : outCust ? 'low' : 'info' },
      { label: 'Offences (90 days, SA2)', value: crime?.total_offences ?? '–' },
      { label: 'Stops', value: stops.length },
    ],
    links: dedupeLinks(links, 150),
    events: events.slice(0, 25),
    sections: [
      { title: 'Demographics', rows: [
        { label: 'Usual resident population (2021, suburb)', value: fmtN(s.urp) },
        ...(sa2 ? [
          { label: `Estimated population ${sa2.popYear ?? ''} (SA2 ${sa2.name})`.replace('  ', ' '), value: fmtN(sa2.pop) },
          { label: 'Population density (SA2)', value: sa2.density != null ? `${fmtN(sa2.density)} /km²` : '–' },
          { label: 'Annual growth (SA2)', value: sa2.growthPct != null ? `${sa2.growthPct}%` : '–' },
          { label: 'Median age (SA2, 2024)', value: sa2.medianAge ?? '–' },
          { label: 'Median total income (SA2, 2022)', value: sa2.medianIncome != null ? `$${fmtN(sa2.medianIncome)} / yr` : '–' },
          { label: 'Median household income (SA2, 2021)', value: sa2.hhIncomeWeekly != null ? `$${fmtN(sa2.hhIncomeWeekly)} / wk` : '–' },
        ] : []),
        { label: 'SEIFA advantage/disadvantage decile (1 = most disadvantaged)', value: s.irsad ?? '–' },
      ] },
      ...(crime || div ? [{ title: 'Crime', rows: [
        ...(crime ? [{ label: `Offences, last 90 days (SA2 ${sa2!.name})`, value: crime.total_offences }, { label: 'Offences per km²', value: crime.offences_per_sqkm }, { label: 'Top offence', value: crime.top_offence }] : []),
        ...(div ? [{ label: `${div.name} division, 12 months`, value: `${fmtN(div.props.total_offences_12m)} (${div.props.change_pct > 0 ? '+' : ''}${div.props.change_pct}% y/y)` }] : []),
        ...crimeRows,
      ] }] : []),
      { title: 'Key assets', rows: [
        { label: 'Schools', value: assets.school }, { label: 'Police stations / beats', value: assets.police }, { label: 'Fire stations', value: assets.fire },
        { label: 'Ambulance stations', value: assets.ambulance }, { label: 'Hospitals (EDs)', value: assets.hospital }, { label: 'SES / rescue', value: assets.ses + assets.rescue },
        { label: 'Train/ferry stations', value: stops.filter((x) => x.station).length }, { label: 'Public transport stops', value: stops.length }, { label: 'Wikidata places', value: wiki.length },
      ] },
      { title: 'Live now', rows: [
        { label: 'Vehicles inside', value: vehicles.length }, { label: 'Traffic incidents', value: by('incident').filter((e) => e.kind !== 'roadworks').length }, { label: 'Roadworks', value: by('incident', 'roadworks').length },
        { label: 'Unplanned outages', value: by('outage', 'outage').length }, { label: 'Planned outages', value: by('outage', 'planned-outage').length }, { label: 'Traffic cameras', value: by('camera').length },
        { label: 'Fires / hotspots', value: by('fire').length },
      ] },
      ...(overlays.length ? [{ title: 'Hazard overlays (City Plan 2014, polygons intersecting)', rows: overlays.map((o) => ({ label: o.label, value: o.count == null ? 'unavailable' : o.count ? `present (${o.count})` : 'none' })) }] : []),
    ],
    geometry: polyGeom(s.poly),
    updated: nowS(),
  };
}
// Neighbour test: some vertex of one polygon lies within ~60 m of the other's boundary/interior.
function sharesEdge(a: Suburb, b: Suburb): boolean {
  const ring = decimate(b.poly[0][0], 80);
  for (const [x, y] of ring) if (inBox(x, y, [a.bbox[0] - 0.001, a.bbox[1] - 0.001, a.bbox[2] + 0.001, a.bbox[3] + 0.001]) && (inMulti(x, y, a.poly) || distToGeom(x, y, { type: 'MultiPolygon', coordinates: a.poly }) < 60)) return true;
  return false;
}

// ---------------------------------------------------------------- live entities (incident, camera, aircraft, outage, fire, weather-station, live features)
function liveDossier(e: LiveEnt): FDossier {
  const { lon, lat } = e, p = e.props;
  const links: EntityLink[] = [...locatedIn(lon, lat)];
  const metrics: Metric[] = [];
  const sections: FDossier['sections'] = [];
  switch (e.type) {
    case 'incident': {
      links.push(...nearLinks(lon, lat, { cameras: 2000, limit: 3 }));
      // routes affected: stops within 300 m of the incident → their routes
      const near = G.stopGrid.near(lon, lat, 300, 12);
      const routes = new Map<string, Route>();
      for (const { item } of near) for (const sn of item.routes) { const r = G.routeByShort.get(sn); if (r) routes.set(r.routeId, r); }
      for (const r of [...routes.values()].slice(0, 12)) links.push({ rel: 'affects-route', entity: routeRef(r) });
      for (const { item, d } of near.slice(0, 5)) links.push({ rel: 'near-stop', entity: stopRef(item), distanceM: Math.round(d) });
      for (const { item, d } of vehicleGrid().near(lon, lat, 800, 6)) links.push({ rel: 'vehicle-nearby', entity: vehicleRef(item.f), distanceM: Math.round(d) });
      links.push(...nearLinks(lon, lat, { incidents: 1500, assets: 500, limit: 3 }, e.id));
      metrics.push({ label: 'Priority', value: p.priority ?? '–' }, { label: 'Routes affected', value: routes.size }, { label: 'Vehicles within 800 m', value: vehicleGrid().near(lon, lat, 800).length });
      break;
    }
    case 'camera':
      links.push(...nearLinks(lon, lat, { incidents: 2000, stops: 300, cameras: 1500, limit: 4 }, e.id));
      metrics.push({ label: 'Incidents within 2 km', value: links.filter((l) => l.entity.type === 'incident').length });
      break;
    case 'aircraft':
      links.push(...nearLinks(lon, lat, { wiki: 1500, assets: 1500, limit: 3 }));
      metrics.push({ label: 'Altitude', value: p.altitude_ft ?? '–', unit: 'ft' }, { label: 'Speed', value: p.speed_kt ?? '–', unit: 'kt' }, { label: 'Heading', value: p.heading ?? '–', unit: '°' }, { label: 'Vertical rate', value: p.vertical_rate_fpm ?? '–', unit: 'ft/min' }, { label: 'Squawk', value: p.squawk ?? '–', severity: ['7500', '7600', '7700'].includes(String(p.squawk)) ? 'critical' : 'info' });
      break;
    case 'outage': {
      const m = toMulti(e.geom);
      const inside = (x: number, y: number) => (m ? inMulti(x, y, m) : dist(x, y, lon, lat) < 300);
      const box = (m && bboxOf(m)) || around(lon, lat, 300);
      for (const n of String(p.suburbs ?? '').split(',').map((x) => x.trim()).filter(Boolean)) { const s = findSuburb(n); if (s) links.push({ rel: 'affects', entity: suburbRef(s) }); }
      const ac = assetCounts(inside, box);
      for (const a of ac.list.slice(0, 10)) links.push({ rel: 'affects', entity: assetRef(a) });
      const st = G.stops.filter((s) => inBox(s.lon, s.lat, box) && inside(s.lon, s.lat));
      for (const s of st.slice(0, 8)) links.push({ rel: 'affects', entity: stopRef(s) });
      links.push(...nearLinks(lon, lat, { outages: 3000, cameras: 2000, limit: 3 }, e.id));
      metrics.push({ label: 'Customers affected', value: p.customers_affected ?? '–', severity: (p.customers_affected ?? 0) >= 1000 ? 'high' : (p.customers_affected ?? 0) >= 200 ? 'medium' : 'low' }, { label: 'Assets inside', value: ac.list.length }, { label: 'Stops inside', value: st.length });
      break;
    }
    case 'fire':
      for (const s of G.suburbs.filter((s) => dist(lon, lat, s.c[0], s.c[1]) < 10000).sort((a, b) => dist(lon, lat, a.c[0], a.c[1]) - dist(lon, lat, b.c[0], b.c[1])).slice(0, 6)) links.push({ rel: 'threatens', entity: suburbRef(s), distanceM: Math.round(dist(lon, lat, s.c[0], s.c[1])) });
      links.push(...nearLinks(lon, lat, { assets: 5000, fires: 10000, stations: 15000, limit: 4 }, e.id));
      break;
    default:
      links.push(...nearLinks(lon, lat, { stations: 5000, cameras: 2000, stops: 400, assets: 1000, limit: 3 }, e.id));
  }
  if (e.type === 'weather-station') {
    if (e.kind === 'bom') metrics.push({ label: 'Temperature', value: p.air_temp_c ?? '–', unit: '°C' }, { label: 'Wind', value: p.wind_kmh ?? '–', unit: 'km/h' }, { label: 'Gusts', value: p.gust_kmh ?? '–', unit: 'km/h', severity: (p.gust_kmh ?? 0) >= 90 ? 'high' : (p.gust_kmh ?? 0) >= 65 ? 'medium' : 'info' }, { label: 'Rain since 9am', value: p.rain_since_9am_mm ?? 0, unit: 'mm' }, { label: 'Humidity', value: p.humidity_pct ?? '–', unit: '%' });
    if (e.kind === 'gauge') metrics.push({ label: /stream/i.test(p.sensor_type) ? 'Stream height' : 'Rain since 9am', value: p.value ?? '–', unit: p.unit_of_measure }, ...(p.minor != null ? [{ label: 'Minor / moderate / major', value: `${p.minor} / ${p.moderate} / ${p.major}`, unit: 'm' }, { label: 'Status', value: p.flood_status ?? '–', severity: (/major/i.test(p.flood_status ?? '') && !/below/i.test(p.flood_status ?? '') ? 'critical' : /below/i.test(p.flood_status ?? '') ? 'info' : 'medium') as Severity }] : []));
    if (e.kind === 'air-quality') metrics.push({ label: 'Rating', value: p.rating ?? '–', severity: (p.rating_level ?? 0) >= 5 ? 'high' : (p.rating_level ?? 0) >= 4 ? 'medium' : 'info' });
  }
  if (e.kind === 'bushfire') metrics.push({ label: 'Warning level', value: p.warning_level ?? '–', severity: /emergency/i.test(p.warning_level ?? '') ? 'critical' : /watch/i.test(p.warning_level ?? '') ? 'high' : /advice/i.test(p.warning_level ?? '') ? 'medium' : 'low' }, { label: 'Status', value: p.status ?? '–' }, { label: 'Vehicles on scene', value: p.vehicles_on_scene ?? '–' });
  if (e.kind === 'hotspot') metrics.push({ label: 'Confidence', value: p.confidence_pct ?? '–', unit: '%' }, { label: 'Fire power', value: p.power_mw ?? '–', unit: 'MW' }, { label: 'Observed', value: p.hours_ago ?? '–', unit: 'h ago' });
  if (e.kind === 'ed') {
    const h = G.assetGrid.near(lon, lat, 400).find((x) => x.item.kind === 'hospital');
    if (h) links.unshift({ rel: 'facility', entity: assetRef(h.item), distanceM: Math.round(h.d) });
  }
  if (e.kind === 'ed') metrics.push({ label: 'Waiting', value: p.waiting ?? '–' }, { label: 'Median wait', value: p.median_wait_min ?? '–', unit: 'min', severity: (p.median_wait_min ?? 0) >= 90 ? 'medium' : 'info' }, { label: 'Treatment spaces', value: p.treatment_spaces ?? '–' });
  if (e.kind === 'dam') metrics.push({ label: 'Full', value: p.percent_full ?? '–', unit: '%', severity: p.spilling ? 'medium' : 'info' }, { label: 'Volume', value: fmtN(p.current_volume_ml), unit: 'ML' });
  const events = uniqEvents(evs({ entity: { type: e.type, id: e.id }, near: { lon, lat, m: e.type === 'fire' ? 5000 : 1000 } }, 20));
  return {
    entity: liveRef(e),
    properties: flatProps({ ...p, lon: round6(lon), lat: round6(lat) }, 45),
    metrics,
    links: dedupeLinks(links, 80),
    events,
    sections,
    geometry: e.geom ? (e.geom.type.includes('Polygon') ? polyGeom(toMulti(e.geom)!) : e.geom) : { type: 'Point', coordinates: [lon, lat] },
    updated: Math.floor(L.updated / 1000) || nowS(),
  };
}

// ---------------------------------------------------------------- warning (BoM / TransLink alerts)
function warning(id: string): FDossier {
  const w = L.warnings.find((x) => x.id === id || x.id === `transit-${id}` || x.id === `bom-${id}`);
  if (!w) throw new NotFound(`warning ${id} not active`);
  const links: EntityLink[] = [];
  for (const rid of w.routeIds ?? []) { const r = G.routeById.get(rid); if (r) links.push({ rel: 'affects', entity: routeRef(r) }); }
  for (const sid of (w.stopIds ?? []).slice(0, 40)) { const s = G.stopById.get(sid); if (s) links.push({ rel: 'affects', entity: stopRef(s) }); }
  if (w.kind === 'transit') for (const f of transitState.vehicles.filter((v) => v.properties.routeId && w.routeIds?.includes(v.properties.routeId)).slice(0, 20)) links.push({ rel: 'affects', entity: vehicleRef(f) });
  return {
    entity: warnRef(w),
    properties: flatProps({ title: w.title, source: w.kind === 'bom' ? 'Bureau of Meteorology' : 'TransLink', active: w.active, start: w.start ? new Date(w.start * 1000).toISOString() : undefined, ...w.props }),
    metrics: [{ label: 'Routes affected', value: w.routeIds?.length ?? 0 }, { label: 'Stops affected', value: w.stopIds?.length ?? 0 }],
    links: dedupeLinks(links, 120),
    events: evs({ entity: { type: 'warning', id: w.id } }, 5),
    updated: nowS(),
  };
}

// ---------------------------------------------------------------- crime areas (sa2-<code> | div-<slug>)
function crimeArea(id: string): FDossier {
  let poly: MultiPoly, ref: EntityRef, props: Record<string, unknown>, rows: Rows = [];
  const metrics: Metric[] = [];
  const links: EntityLink[] = [];
  if (id.startsWith('sa2-')) {
    const s: SA2 | undefined = G.sa2.get(id.slice(4));
    if (!s) throw new NotFound(`SA2 ${id} not found`);
    poly = s.poly; ref = sa2Ref(s);
    const c = s.crime ?? {};
    props = flatProps({ sa2: s.name, sa2Code: s.code, sa3: s.sa3, lga: c.lga, period: c.period_from ? `${c.period_from} → ${c.period_to}` : undefined, totalOffences: c.total_offences, offencesPerKm2: c.offences_per_sqkm, topOffence: c.top_offence, population: s.pop, medianAge: s.medianAge });
    rows = Object.entries(c).filter(([k, v]) => typeof v === 'number' && !/total|area|per_sqkm/.test(k)).map(([k, v]) => ({ label: k.replace(/_/g, ' '), value: v as number })).sort((a, b) => Number(b.value) - Number(a.value));
    metrics.push({ label: 'Offences (90 days)', value: c.total_offences ?? '–' }, { label: 'Per km²', value: c.offences_per_sqkm ?? '–' }, { label: 'Per 1,000 residents', value: s.pop && c.total_offences ? Math.round((1000 * c.total_offences) / s.pop * 10) / 10 : '–' });
    const d = G.divisions.find((x) => inBox(s.c[0], s.c[1], x.bbox) && inMulti(s.c[0], s.c[1], x.poly));
    if (d) links.push({ rel: 'policed-by', entity: divisionRef(d) });
  } else {
    const d: Division | undefined = G.divisions.find((x) => `div-${x.id}` === id || x.id === id);
    if (!d) throw new NotFound(`division ${id} not found`);
    poly = d.poly; ref = divisionRef(d);
    props = flatProps(d.props);
    rows = ['assault', 'sexual', 'robbery', 'unlawful_entry', 'property_damage', 'vehicle_theft', 'other_theft', 'fraud', 'drug', 'dv_order_breach', 'weapons', 'good_order', 'traffic'].filter((k) => d.props[k] != null).map((k) => ({ label: k.replace(/_/g, ' '), value: d.props[k] }));
    const ch = Number(d.props.change_pct);
    metrics.push({ label: 'Offences (12 months)', value: d.props.total_offences_12m ?? '–' }, { label: 'Change y/y', value: Number.isFinite(ch) ? ch : '–', unit: '%', severity: ch >= 40 ? 'medium' : ch >= 20 ? 'low' : 'info' }, { label: 'Per km²', value: d.props.offences_per_sqkm ?? '–' });
    for (const s of G.sa2.values()) if (s.crime && inBox(s.c[0], s.c[1], d.bbox) && inMulti(s.c[0], s.c[1], d.poly)) links.push({ rel: 'contains', entity: sa2Ref(s) });
  }
  const box = bboxOf(poly)!;
  for (const s of G.suburbs) if (inBox(s.c[0], s.c[1], box) && inMulti(s.c[0], s.c[1], poly)) links.push({ rel: 'contains', entity: suburbRef(s) });
  for (const a of assetCounts((x, y) => inMulti(x, y, poly), box).list.filter((a) => a.kind === 'police')) links.push({ rel: 'contains', entity: assetRef(a) });
  return {
    entity: ref, properties: props, metrics, links: dedupeLinks(links, 120),
    events: uniqEvents([...evs({ entity: { type: 'crime-area', id } }, 5), ...evs({ poly, category: ['crime', 'traffic', 'hazard'] }, 15)]),
    sections: [{ title: 'Offences by category', rows }], geometry: polyGeom(poly), updated: nowS(),
  };
}

// ---------------------------------------------------------------- places (wikidata:Q… | <lon>,<lat>) and generic features
function wikiPlace(qid: string): FDossier {
  const w = G.wiki.find((x) => x.id === qid);
  if (!w) throw new NotFound(`place ${qid} not found`);
  return {
    entity: wikiRef(w),
    properties: flatProps({ name: w.name, description: w.description, type: w.type, heritageListed: w.heritage || undefined, wikidata: `https://www.wikidata.org/wiki/${w.id}`, lon: w.lon, lat: w.lat }),
    links: dedupeLinks([...locatedIn(w.lon, w.lat), ...nearLinks(w.lon, w.lat, { stops: 400, cameras: 1500, incidents: 1000, assets: 800, wiki: 500, vehicles: 300, limit: 4 })]),
    events: evs({ near: { lon: w.lon, lat: w.lat, m: 800 } }, 15),
    geometry: { type: 'Point', coordinates: [w.lon, w.lat] },
    updated: nowS(),
  };
}

const layerFc = new Map<string, { t: number; fs: any[] }>(); // tiny cache of parsed small layers (≤ 3 entries, ≤ 5,000 features)
const STATIC_MAX = 15000; // larger static layers are queried around the point instead of loaded whole
async function layerFeatures(layerId: string, near?: [number, number]): Promise<any[]> {
  const l = G.layerById.get(layerId);
  if (!l?.dataUrl) throw new NotFound(`layer ${layerId} has no geometry`);
  const big = l.kind === 'remote-geo' || (l.featureCount ?? 0) > STATIC_MAX;
  if (big || (near && layerId.startsWith('bcc:') && (l.featureCount ?? 0) > 2000)) {
    if (!near) throw new NotFound(`layer ${layerId} needs a location: use id "${layerId}|@<lon>,<lat>" or ?lon=&lat=`);
    // BCC layers with an ArcGIS twin: point-buffer query straight to the FeatureServer (the bcc static route ignores bbox)
    const hub = layerId.startsWith('bcc:') ? hubUrl(layerId.slice(4)) : undefined;
    if (hub) {
      const j = await arcgis(hub, { geometry: `${near[0]},${near[1]}`, geometryType: 'esriGeometryPoint', inSR: 4326, distance: 60, units: 'esriSRUnit_Meter', spatialRel: 'esriSpatialRelIntersects', outFields: '*', outSR: 4326, returnGeometry: 'true', resultRecordCount: 50, f: 'geojson' }).catch(() => null);
      if (j?.features) return j.features;
    }
    if (!big) throw new NotFound(`layer ${layerId} too large to scan`);
    const b = around(near[0], near[1], 150).map((x) => x.toFixed(5)).join(',');
    return featuresOnce(`layer:${layerId}`, `${l.dataUrl}${l.dataUrl.includes('?') ? '&' : '?'}bbox=${b}`, 30000);
  }
  const c = layerFc.get(layerId);
  if (c && Date.now() - c.t < (l.kind === 'live' ? 30_000 : 5 * 60_000)) return c.fs;
  const fs = await featuresOnce(`layer:${layerId}`, l.dataUrl, 60000);
  if (fs.length <= 5000) {
    layerFc.set(layerId, { t: Date.now(), fs });
    while (layerFc.size > 3) layerFc.delete(layerFc.keys().next().value as string);
  }
  return fs;
}
const featKey = (f: any) => String(f.id ?? f.properties?.id ?? f.properties?.objectid ?? f.properties?.OBJECTID ?? f.properties?.globalid ?? '');

async function feature(id: string, q: { lon?: number; lat?: number }): Promise<FDossier> {
  if (id.startsWith('layer:')) return layerDossier(id.slice(6));
  const bar = id.indexOf('|');
  if (bar < 0) throw new NotFound('feature id must be "<layerId>|<featureKey>"');
  const layerId = id.slice(0, bar), fk = id.slice(bar + 1);
  // live feature entities (dams, ED, earthquakes) and gazetteer assets resolve from memory
  const live = L.byKey.get(key('feature', id));
  if (live) return liveDossier(live);
  const asset = G.assets.find((a) => a.layerId === layerId && a.key === fk);
  let at: [number, number] | undefined = fk.startsWith('@') ? (fk.slice(1).split(',').map(Number) as [number, number]) : q.lon != null && q.lat != null ? [q.lon, q.lat] : asset ? [asset.lon, asset.lat] : undefined;
  if (at && !at.every(Number.isFinite)) at = undefined;
  const fs = await layerFeatures(layerId, at);
  let f = fk.startsWith('@') ? undefined : fs.find((x) => featKey(x) === fk);
  if (!f && at) {
    let bd = 80;
    for (const x of fs) { const d = distToGeom(at[0], at[1], x.geometry); if (d < bd) (bd = d), (f = x); }
  }
  if (!f) throw new NotFound(`feature ${fk} not found in ${layerId}`);
  const c = repPoint(f.geometry) ?? at;
  const l = G.layerById.get(layerId);
  const title = String(f.properties?.title ?? f.properties?.name ?? f.properties?.Name ?? asset?.name ?? Object.values(f.properties ?? {}).find((v) => typeof v === 'string' && v.length > 2 && v.length < 80) ?? `${l?.title ?? layerId} feature`);
  const ref: EntityRef = { type: 'feature', id: `${layerId}|${featKey(f) || (c ? `@${round6(c[0])},${round6(c[1])}` : fk)}`, title, subtitle: asset ? assetLabel(asset.kind) : l?.title, lon: c?.[0], lat: c?.[1], layerId };
  const ed = asset?.kind === 'hospital' ? L.ents.find((x) => x.kind === 'ed' && dist(x.lon, x.lat, asset.lon, asset.lat) < 400) : undefined;
  const links: EntityLink[] = ed ? [{ rel: 'emergency-department', entity: liveRef(ed) }] : [];
  if (l) links.push({ rel: 'from-layer', entity: { type: 'feature', id: `layer:${layerId}`, title: l.title, subtitle: `Layer · ${l.source}`, layerId } });
  if (c) links.push(...locatedIn(c[0], c[1]), ...nearLinks(c[0], c[1], { stops: 500, cameras: 2000, incidents: 1500, outages: 1000, assets: 800, wiki: 400, vehicles: 400, limit: 4 }));
  const g = f.geometry;
  return {
    entity: ref,
    properties: flatProps(f.properties ?? {}, 50),
    links: dedupeLinks(links),
    events: c ? evs({ near: { lon: c[0], lat: c[1], m: 1000 } }, 15) : [],
    geometry: g?.type?.includes('Polygon') ? polyGeom(toMulti(g)!) : g,
    updated: nowS(),
  };
}

function layerDossier(layerId: string): FDossier {
  const l = G.layerById.get(layerId);
  if (!l) throw new NotFound(`layer ${layerId} not in catalog`);
  const related = G.layers.filter((x) => x.id !== l.id && x.theme === l.theme && x.source === l.source).slice(0, 10);
  return {
    entity: { type: 'feature', id: `layer:${l.id}`, title: l.title, subtitle: `Layer · ${l.source} · ${l.theme}`, layerId: l.id },
    properties: flatProps({ layerId: l.id, title: l.title, source: l.source, theme: l.theme, kind: l.kind, geometry: l.geometry, features: l.featureCount, description: l.description, minZoom: l.minZoom }),
    metrics: l.featureCount != null ? [{ label: 'Features', value: l.featureCount }] : [],
    links: related.map((x) => ({ rel: 'related-layer', entity: { type: 'feature' as const, id: `layer:${x.id}`, title: x.title, subtitle: `Layer · ${x.source}`, layerId: x.id } })),
    events: [],
    updated: nowS(),
  };
}

// ---------------------------------------------------------------- dispatcher
export async function dossier(type: string, id: string, q: { lon?: number; lat?: number } = {}): Promise<FDossier> {
  switch (type) {
    case 'vehicle': return vehicle(id);
    case 'route': return route(id);
    case 'stop': return stop(id);
    case 'suburb': return suburb(id);
    case 'warning': return warning(id);
    case 'crime-area': return crimeArea(id);
    case 'feature': return feature(id, q);
    case 'place': {
      if (id.startsWith('wikidata:')) return wikiPlace(id.slice(9));
      if (/^Q\d+$/.test(id)) return wikiPlace(id);
      const [lon, lat] = id.split(',').map(Number);
      if (Number.isFinite(lon) && Number.isFinite(lat)) return (await import('./place.ts')).placeDossier(lon, lat, 400);
      throw new NotFound(`place ${id} not understood (use wikidata:Q… or <lon>,<lat>)`);
    }
    case 'incident': case 'camera': case 'aircraft': case 'outage': case 'fire': case 'weather-station': {
      const e = L.byKey.get(key(type, id));
      if (!e) {
        const hist = queryEvents({ entity: { type, id } });
        throw new NotFound(hist.length ? `${type} ${id} is no longer reported by the source (last event: ${hist[0].title})` : `${type} ${id} not found in live feeds`);
      }
      return liveDossier(e);
    }
    default: throw new NotFound(`unknown entity type ${type}`);
  }
}
export { findSuburb, nearestSuburb, refKey };
