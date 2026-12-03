// Live entity snapshot: every real-time object the console can pivot on (incidents, cameras, aircraft, outages, fires,
// stations, warnings, vehicles), normalised to LiveEnt and indexed on a grid. Refreshed by the fusion poll loop.
import type { EntityRef, EntityType } from '../../../../shared/types.ts';
import { state as transit, type VehicleFeature } from '../transit/realtime.ts';
import { type BBox, type Geometry, Grid, bboxOf, dist, inBox, repPoint } from './geo.ts';
import { G, modeLabel, slug } from './gazetteer.ts';
import { features } from './sources.ts';

export interface LiveEnt {
  type: EntityType; id: string; title: string; subtitle?: string; lon: number; lat: number; layerId: string;
  kind: string; // finer category: crash | hazard | flooding | roadworks | special-event | congestion | camera | aircraft | outage | planned-outage | bushfire | hotspot | bom | gauge | air-quality | dam | ed | earthquake
  props: Record<string, any>;
  geom?: Geometry; bbox?: BBox; // area/line geometry (outages, closures)
}
export interface Warning { id: string; title: string; kind: 'bom' | 'transit'; props: Record<string, any>; routeIds?: string[]; stopIds?: string[]; active: boolean; start?: number }

// Greater Brisbane / SEQ focus area for state-wide feeds.
export const SEQ: BBox = [152.3, -28.25, 153.6, -26.4];
export const BRISBANE: BBox = [152.65, -27.8, 153.55, -27.0];
export const CBD: [number, number] = [153.0251, -27.4698];

export const L = {
  ents: [] as LiveEnt[],
  byKey: new Map<string, LiveEnt>(),
  grid: new Grid<LiveEnt>(),
  warnings: [] as Warning[],
  updated: 0,
};
export const key = (type: string, id: string) => `${type}:${id}`;
export const liveRef = (e: LiveEnt): EntityRef => ({ type: e.type, id: e.id, title: e.title, subtitle: e.subtitle, lon: e.lon, lat: e.lat, layerId: e.layerId });

const TRAFFIC: [string, string][] = [
  ['traffic-crashes', 'crash'], ['traffic-hazards', 'hazard'], ['traffic-flooding', 'flooding'],
  ['traffic-roadworks', 'roadworks'], ['traffic-special-events', 'special-event'], ['traffic-congestion', 'congestion'],
];
const TTL = 50_000;
const feed = (slug: string) => features(`feed:${slug}`, `/api/feeds/${slug}`, TTL, 30000);
const geomOf = (g: any): Geometry => (g && g.type !== 'Point' && g.type !== 'MultiPoint' ? g : undefined);

export const isHeli = (p: Record<string, any>) => p.category === 'A7' || /^(H|R[24]\d|EC|AS3|AS5|B06|B407|B412|S76|S92|AW1|A1[03]9|MD5|BK1|EXPL|NH90|UH|AS65)/i.test(String(p.type ?? ''));

export async function refreshLive() {
  const ents: LiveEnt[] = [];
  const push = (e: Omit<LiveEnt, 'lon' | 'lat'> & { lon?: number; lat?: number }, g?: any) => {
    const c = e.lon !== undefined && e.lat !== undefined ? [e.lon, e.lat] : repPoint(g);
    if (!c) return;
    const geom = geomOf(g);
    ents.push({ ...e, lon: c[0], lat: c[1], ...(geom ? { geom, bbox: bboxOf(geom) ?? undefined } : {}) });
  };
  const [traffic, cams, air, obs, warn, fires, hot, quakes, aq, dams, outU, outP, ed, gauges] = await Promise.all([
    Promise.all(TRAFFIC.map(([s]) => feed(s))), feed('traffic-cameras'), feed('aircraft'), feed('weather-observations'), feed('weather-warnings'),
    feed('bushfires'), feed('fire-hotspots'), feed('earthquakes'), feed('air-quality'), feed('dam-levels'), feed('power-outages'), feed('power-outages-planned'), feed('ed-waits'),
    features('bcc:telemetry', '/api/bcc/geo/telemetry-sensors-rainfall-and-stream-heights-observations', 5 * 60_000, 60000),
  ]);
  traffic.forEach((fs, i) => {
    const [slugName, kind] = TRAFFIC[i];
    for (const f of fs) {
      const p = f.properties, c = repPoint(f.geometry);
      if (!c || !inBox(c[0], c[1], SEQ)) continue;
      push({ type: 'incident', id: String(p.id ?? f.id), kind, title: p.title ?? `${p.event_type}: ${p.road}`, subtitle: [p.event_subtype !== 'N/A' && p.event_subtype, p.locality, p.impact].filter(Boolean).join(' · '), layerId: `live:${slugName}`, props: p }, f.geometry);
    }
  });
  for (const f of cams) {
    const p = f.properties;
    push({ type: 'camera', id: String(p.id ?? f.id), kind: 'camera', title: p.title, subtitle: `Traffic camera · ${p.locality ?? p.district ?? ''}`.trim(), layerId: 'live:traffic-cameras', props: p }, f.geometry);
  }
  for (const f of air) {
    const p = f.properties;
    const heli = isHeli(p);
    push({
      type: 'aircraft', id: String(p.icao24 ?? f.id), kind: 'aircraft', title: String(p.callsign || p.registration || p.icao24).trim(),
      subtitle: [heli ? 'Helicopter' : 'Aircraft', p.type, p.registration, p.onGround ? 'on ground' : p.altitude_ft != null ? `${Number(p.altitude_ft).toLocaleString('en-AU')} ft` : null].filter(Boolean).join(' · '),
      layerId: 'live:aircraft', props: { ...p, helicopter: heli },
    }, f.geometry);
  }
  for (const f of obs) {
    const p = f.properties;
    push({ type: 'weather-station', id: `bom-${p.wmo ?? f.id}`, kind: 'bom', title: `${p.station} weather station`, subtitle: p.title, layerId: 'live:weather-observations', props: p }, f.geometry);
  }
  for (const f of gauges) {
    const p = f.properties;
    const stream = /stream/i.test(String(p.sensor_type));
    push({
      type: 'weather-station', id: `gauge-${p.gauge}`, kind: 'gauge', title: `${p.location_name} ${stream ? 'stream gauge' : 'rain gauge'}`,
      subtitle: `${p.value ?? '–'} ${p.unit_of_measure ?? ''}${stream && p.flood_status ? ` · ${p.flood_status}` : ''}`.trim(), layerId: 'bcc:telemetry-sensors-rainfall-and-stream-heights-observations', props: p,
    }, f.geometry);
  }
  for (const f of aq) {
    const p = f.properties;
    push({ type: 'weather-station', id: `aq-${slug(String(p.station))}`, kind: 'air-quality', title: `${p.station} air quality station`, subtitle: `Air quality: ${p.rating}`, layerId: 'live:air-quality', props: p }, f.geometry);
  }
  for (const f of fires) {
    const p = f.properties, c = repPoint(f.geometry);
    if (!c || !inBox(c[0], c[1], SEQ)) continue;
    push({ type: 'fire', id: String(f.id ?? p.id), kind: 'bushfire', title: p.title, subtitle: [p.warning_level, p.status, p.locality].filter(Boolean).join(' · '), layerId: 'live:bushfires', props: p }, f.geometry);
  }
  for (const f of hot) {
    const p = f.properties, c = repPoint(f.geometry);
    if (!c || !inBox(c[0], c[1], SEQ)) continue;
    push({ type: 'fire', id: `hs-${f.id}`, kind: 'hotspot', title: `Satellite hotspot (${p.satellite ?? 'sat'})`, subtitle: `${p.hours_ago ?? '?'} h ago · confidence ${p.confidence_pct ?? '?'}%`, layerId: 'live:fire-hotspots', props: p }, f.geometry);
  }
  for (const f of quakes) {
    const p = f.properties, c = repPoint(f.geometry);
    if (!c || dist(c[0], c[1], CBD[0], CBD[1]) > 1000e3) continue;
    push({ type: 'feature', id: `live:earthquakes|${f.id}`, kind: 'earthquake', title: p.title, subtitle: `${p.depth_km ?? '?'} km deep · ${p.hours_ago ?? '?'} h ago`, layerId: 'live:earthquakes', props: p }, f.geometry);
  }
  for (const f of dams) {
    const p = f.properties;
    push({ type: 'feature', id: `live:dam-levels|${f.id ?? p.dam}`, kind: 'dam', title: `${p.dam} Dam`, subtitle: `${p.percent_full}% full${p.spilling ? ' · spilling' : ''}`, layerId: 'live:dam-levels', props: p }, f.geometry);
  }
  for (const [list, planned] of [[outU, false], [outP, true]] as const)
    for (const f of list) {
      const p = f.properties;
      push({ type: 'outage', id: String(p.event_id ?? f.id), kind: planned ? 'planned-outage' : 'outage', title: p.title, subtitle: `${p.customers_affected ?? '?'} customers · ${p.status ?? ''} · ${p.reason ?? ''}`.replace(/ · $/, ''), layerId: planned ? 'live:power-outages-planned' : 'live:power-outages', props: p }, f.geometry);
    }
  for (const f of ed) {
    const p = f.properties;
    push({ type: 'feature', id: `live:ed-waits|${f.id}`, kind: 'ed', title: `${p.facility} ED`, subtitle: `${p.waiting ?? '?'} waiting · median ${p.median_wait_min ?? '?'} min`, layerId: 'live:ed-waits', props: p }, f.geometry);
  }
  const warnings: Warning[] = warn.map((f) => ({
    id: `bom-${slug(String(f.properties.link ?? f.properties.title).replace(/^https?:\/\/[^/]+\/|\.s?html?$/g, '').replace(/\//g, '-'))}`, title: f.properties.title, kind: 'bom' as const, props: f.properties, active: true,
    start: f.properties.issued ? Date.parse(f.properties.issued) / 1000 : undefined,
  }));
  for (const a of transit.alerts)
    warnings.push({ id: `transit-${a.id}`, title: a.header, kind: 'transit', props: { effect: a.effect, cause: a.cause, description: a.description, url: a.url }, routeIds: a.routeIds, stopIds: a.stopIds, active: a.active, start: a.activePeriods[0]?.start ?? undefined });
  L.ents = ents;
  L.byKey = new Map(ents.map((e) => [key(e.type, e.id), e]));
  L.grid = new Grid(ents);
  L.warnings = warnings;
  L.updated = Date.now();
}

// ---- vehicles (read straight from the transit provider's in-memory snapshot)
let vGrid: { ts: number; grid: Grid<VLite> } = { ts: -1, grid: new Grid() };
export interface VLite { lon: number; lat: number; f: VehicleFeature }
export const vehicles = () => transit.vehicles;
export const vehicleById = (id: string) => transit.byId.get(id);
export function vehicleGrid() {
  if (vGrid.ts !== transit.lastOk) vGrid = { ts: transit.lastOk, grid: new Grid(transit.vehicles.map((f) => ({ lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], f }))) };
  return vGrid.grid;
}
export const fmtDelay = (s?: number) => (s == null ? 'no realtime' : Math.abs(s) < 60 ? 'on time' : `${Math.round(Math.abs(s) / 60)} min ${s > 0 ? 'late' : 'early'}`);
export function vehicleRef(f: VehicleFeature): EntityRef {
  const v = f.properties;
  return {
    type: 'vehicle', id: v.id, title: `${v.routeShortName ?? v.routeId ?? '?'} ${v.headsign ? `→ ${v.headsign}` : ''}`.trim(),
    subtitle: `${modeLabel(v.mode)}${v.label ? ` ${v.label}` : ''} · ${fmtDelay(v.delaySeconds)}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], layerId: 'transit:vehicles',
  };
}
export const transitState = transit;
export const routeOf = (id?: string) => (id ? G.routeById.get(id) : undefined);
