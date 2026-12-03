// GTFS-RT polling (VehiclePositions + TripUpdates + alerts) and the joins against static GTFS.
import zlib from 'node:zlib';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import type { TransitMode, VehicleProps } from '../../../../shared/types.ts';
import { fetchWithTimeout } from '../../lib/http.ts';
import {
  type StaticData, dayStart, patternLen, patternStop, routeFor, serviceDateFor, stopOffsets, tripActiveOn, ymdAdd, ymdOf,
} from './static.ts';

// Minimal GeoJSON types (avoid depending on @types/geojson from the server workspace).
type Point = { type: 'Point'; coordinates: [number, number] };
type LineString = { type: 'LineString'; coordinates: [number, number][] };
type Feature<G, P = Record<string, any>> = { type: 'Feature'; id?: string; geometry: G; properties: P };
type FeatureCollection<G> = { type: 'FeatureCollection'; features: Feature<G>[] };

const FeedMessage = GtfsRealtimeBindings.transit_realtime.FeedMessage;
const RT = 'https://gtfsrt.api.translink.com.au/api/realtime/SEQ';

export type Vehicle = VehicleProps & {
  currentStatus?: string; // IN_TRANSIT_TO | STOPPED_AT | INCOMING_AT
  stopSequence?: number;
  stopName?: string;
  startTime?: string;
  bearingSource?: 'shape' | 'motion';
};
export type VehicleFeature = Feature<Point, Vehicle>;

interface Stu { seq?: number; stopId?: string; arrTime?: number; arrDelay?: number; depTime?: number; depDelay?: number; rel?: string }
interface TripUpdate { tripId: string; routeId?: string; startDate?: string; startTime?: string; rel?: string; vehicleId?: string; timestamp?: number; stus: Stu[] }
export interface Alert {
  id: string; header: string; description: string; url?: string; cause?: string; effect?: string;
  activePeriods: { start: number | null; end: number | null }[]; routeIds: string[]; stopIds: string[]; active: boolean;
}

export const state = {
  feedTimestamp: 0,
  vehicles: [] as VehicleFeature[],
  byId: new Map<string, VehicleFeature>(),
  byTrip: new Map<string, VehicleFeature>(),
  tripUpdates: new Map<string, TripUpdate>(),
  alerts: [] as Alert[],
  allJson: '{"type":"FeatureCollection","features":[]}',
  allGz: zlib.gzipSync('{"type":"FeatureCollection","features":[]}'),
  lastOk: 0,
  lastError: '' as string,
  staleDropped: 0,
};
let prevPos = new Map<string, { lon: number; lat: number; t: number; bearing?: number; speed?: number }>();

const decode = async (path: string) => {
  const buf = new Uint8Array(await (await fetchWithTimeout(`${RT}/${path}`, { timeoutMs: 15000 })).arrayBuffer());
  return FeedMessage.toObject(FeedMessage.decode(buf), { longs: Number, enums: String }) as any;
};
const tr = (t: any): string => t?.translation?.find((x: any) => /^en/i.test(x.language ?? 'en'))?.text ?? t?.translation?.[0]?.text ?? '';

// ---- geometry helpers ----
const R = 6371008.8, rad = Math.PI / 180;
const dist = (lon1: number, lat1: number, lon2: number, lat2: number) => {
  const x = (lon2 - lon1) * rad * Math.cos(((lat1 + lat2) / 2) * rad), y = (lat2 - lat1) * rad;
  return Math.sqrt(x * x + y * y) * R;
};
const bearingOf = (lon1: number, lat1: number, lon2: number, lat2: number) =>
  Math.round(((Math.atan2((lon2 - lon1) * Math.cos(lat1 * rad), lat2 - lat1) / rad) + 360) % 360);
// Bearing of the shape segment closest to the point (planar, good enough at city scale).
function shapeBearing(c: number[], lon: number, lat: number): number | undefined {
  if (!c || c.length < 4) return undefined;
  const k = Math.cos(lat * rad);
  let best = Infinity, bi = -1;
  for (let i = 0; i < c.length - 2; i += 2) {
    const ax = c[i] * k, ay = c[i + 1], bx = c[i + 2] * k, by = c[i + 3], px = lon * k, py = lat;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = ax + t * dx - px, ey = ay + t * dy - py, d = ex * ex + ey * ey;
    if (d < best) { best = d; bi = i; }
  }
  if (bi < 0 || Math.sqrt(best) * 111320 > 150) return undefined; // >150 m off the shape: don't trust it
  return bearingOf(c[bi], c[bi + 1], c[bi + 2], c[bi + 3]);
}

// ---- TripUpdate helpers ----
const stuDelay = (u: Stu, preferDep: boolean) => (preferDep ? u.depDelay ?? u.arrDelay : u.arrDelay ?? u.depDelay);
// GTFS-RT propagation: delay at stop sequence `seq` = the stop's own update, else the closest preceding update.
function delayAt(tu: TripUpdate | undefined, seq: number, preferDep: boolean): { delay?: number; stu?: Stu; passed: boolean } {
  if (!tu?.stus.length) return { passed: false };
  let prev: Stu | undefined;
  for (const u of tu.stus) {
    if (u.seq === undefined) continue;
    if (u.seq === seq) return { delay: stuDelay(u, preferDep || seq === 1), stu: u, passed: false };
    if (u.seq < seq) prev = u;
    else break;
  }
  if (prev) return { delay: prev.rel === 'NO_DATA' ? undefined : stuDelay(prev, true), passed: false };
  return { passed: true }; // all updates are for later stops → this stop is already served
}

// ---- polling ----
export async function pollVehicles(S: StaticData | null) {
  const [vp, tu] = await Promise.all([decode('VehiclePositions'), decode('TripUpdates').catch((err) => { state.lastError = `TripUpdates: ${err.message}`; return null; })]);
  if (tu) {
    const m = new Map<string, TripUpdate>();
    for (const e of tu.entity ?? []) {
      const t = e.tripUpdate;
      if (!t?.trip?.tripId) continue;
      const stus: Stu[] = (t.stopTimeUpdate ?? []).map((u: any) => ({
        seq: u.stopSequence, stopId: u.stopId, rel: u.scheduleRelationship,
        arrTime: u.arrival?.time || undefined, arrDelay: u.arrival?.delay, depTime: u.departure?.time || undefined, depDelay: u.departure?.delay,
      }));
      stus.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
      m.set(t.trip.tripId, {
        tripId: t.trip.tripId, routeId: t.trip.routeId, startDate: t.trip.startDate, startTime: t.trip.startTime, rel: t.trip.scheduleRelationship,
        vehicleId: t.vehicle?.id, timestamp: t.timestamp, stus,
      });
    }
    state.tripUpdates = m;
  }
  const feedTs = Number(vp.header?.timestamp) || Math.floor(Date.now() / 1000);
  const vehicles: VehicleFeature[] = [];
  const nextPrev = new Map<string, { lon: number; lat: number; t: number; bearing?: number; speed?: number }>();
  let stale = 0;
  for (const e of vp.entity ?? []) {
    const v = e.vehicle;
    const lon = v?.position?.longitude, lat = v?.position?.latitude;
    if (!v || typeof lon !== 'number' || typeof lat !== 'number' || (!lon && !lat)) continue;
    const ts = Number(v.timestamp) || feedTs;
    if (feedTs - ts > 900) { stale++; continue; } // position older than 15 min
    const id = String(v.vehicle?.id ?? e.id);
    const tripId: string | undefined = v.trip?.tripId || undefined;
    const ti = tripId && S ? S.tripIdx.get(tripId) : undefined;
    const route = routeFor(S, ti !== undefined ? S!.routes[S!.tRoute[ti]].routeId : v.trip?.routeId);
    const tu = tripId ? state.tripUpdates.get(tripId) : undefined;
    const stopIdx = v.stopId && S ? S.stopIdx.get(v.stopId) : undefined;
    // current stop sequence: from feed, else position of stopId in the trip's pattern
    let seq: number | undefined = v.currentStopSequence || undefined;
    if (!seq && ti !== undefined && stopIdx !== undefined && S!.tPattern[ti] >= 0) {
      const p = S!.tPattern[ti];
      for (let k = 0; k < patternLen(S!, p); k++) if (patternStop(S!, p, k) === stopIdx) { seq = k + 1; break; }
    }
    let delay: number | undefined;
    if (tu) {
      const stopped = v.currentStatus === 'STOPPED_AT';
      const r = seq ? delayAt(tu, seq, stopped) : { delay: undefined, stu: undefined };
      const u = r.stu ?? (r.delay === undefined ? tu.stus.find((x) => x.rel !== 'NO_DATA') : undefined);
      delay = u ? stuDelay(u, stopped || u.seq === 1) : r.delay;
      // an early arrival followed by an on-time departure is a layover/holding point, not "running early"
      if (u && u.arrDelay !== undefined && u.depDelay !== undefined && u.arrDelay < -120 && u.depDelay > u.arrDelay) delay = u.depDelay;
    }
    // bearing/speed: TransLink's feed has neither → derive from the trip shape, fall back to motion between polls
    const prev = prevPos.get(id);
    let speed: number | undefined = prev?.speed, mBearing = prev?.bearing;
    if (prev && ts > prev.t) {
      const d = dist(prev.lon, prev.lat, lon, lat);
      speed = d / (ts - prev.t) < 45 ? Math.round((d / (ts - prev.t)) * 10) / 10 : undefined;
      if (d > 15) mBearing = bearingOf(prev.lon, prev.lat, lon, lat);
    }
    const shapeI = ti !== undefined ? S!.tShape[ti] : -1;
    const sBearing = shapeI >= 0 ? shapeBearing(S!.shapeCoords[shapeI], lon, lat) : undefined;
    const bearing = v.position.bearing ?? sBearing ?? mBearing;
    nextPrev.set(id, { lon, lat, t: ts, bearing: mBearing, speed });
    const props: Vehicle = {
      id,
      label: v.vehicle?.label || undefined,
      tripId,
      routeId: route?.routeId ?? v.trip?.routeId,
      routeShortName: route?.shortName,
      routeLongName: route?.longName,
      routeColor: route?.color,
      mode: (route?.mode ?? 'other') as TransitMode,
      headsign: ti !== undefined ? S!.headsigns[S!.tHeadsign[ti]] || undefined : undefined,
      directionId: ti !== undefined ? S!.tDir[ti] : v.trip?.directionId,
      bearing,
      bearingSource: v.position.bearing !== undefined ? undefined : sBearing !== undefined ? 'shape' : mBearing !== undefined ? 'motion' : undefined,
      speed: v.position.speed ?? speed,
      delaySeconds: delay,
      occupancy: v.occupancyStatus || undefined,
      stopId: v.stopId || undefined,
      stopName: stopIdx !== undefined ? S!.stops[stopIdx].name : undefined,
      stopSequence: seq,
      currentStatus: v.currentStatus || undefined,
      startTime: v.trip?.startTime || tu?.startTime,
      timestamp: ts,
    };
    vehicles.push({ type: 'Feature', id, geometry: { type: 'Point', coordinates: [Math.round(lon * 1e6) / 1e6, Math.round(lat * 1e6) / 1e6] }, properties: props });
  }
  prevPos = nextPrev;
  state.feedTimestamp = feedTs;
  state.vehicles = vehicles;
  state.byId = new Map(vehicles.map((f) => [f.properties.id, f]));
  // a trip occasionally appears on 2 vehicles (stale block assignment): prefer the one the TripUpdate names
  const byTrip = new Map<string, VehicleFeature>();
  for (const f of vehicles) {
    const t = f.properties.tripId;
    if (t && (!byTrip.has(t) || state.tripUpdates.get(t)?.vehicleId === f.properties.id)) byTrip.set(t, f);
  }
  state.byTrip = byTrip;
  state.allJson = vehiclesJson(vehicles);
  state.allGz = zlib.gzipSync(state.allJson, { level: 6 });
  state.lastOk = Date.now();
  state.staleDropped = stale;
  if (tu) state.lastError = '';
}

export const vehiclesJson = (features: VehicleFeature[]) =>
  JSON.stringify({ type: 'FeatureCollection', timestamp: state.feedTimestamp, features });

export async function pollAlerts() {
  const m = await decode('alerts');
  const now = Date.now() / 1000;
  state.alerts = (m.entity ?? []).filter((e: any) => e.alert).map((e: any): Alert => {
    const a = e.alert;
    const activePeriods = (a.activePeriod ?? []).map((p: any) => ({ start: p.start || null, end: p.end || null }));
    const ie: any[] = a.informedEntity ?? [];
    return {
      id: String(e.id), header: tr(a.headerText), description: tr(a.descriptionText), url: tr(a.url) || undefined, cause: a.cause, effect: a.effect,
      activePeriods, routeIds: [...new Set(ie.map((x) => x.routeId).filter(Boolean))] as string[], stopIds: [...new Set(ie.map((x) => x.stopId).filter(Boolean))] as string[],
      active: !activePeriods.length || activePeriods.some((p: any) => (p.start ?? 0) <= now && (p.end ?? Infinity) >= now),
    };
  }).sort((a: Alert, b: Alert) => Number(b.active) - Number(a.active) || (b.activePeriods[0]?.start ?? 0) - (a.activePeriods[0]?.start ?? 0));
}

// ---- derived views ----
export function vehicleDetail(S: StaticData | null, f: VehicleFeature) {
  const v = f.properties;
  const now = Math.floor(Date.now() / 1000);
  const ti = v.tripId && S ? S.tripIdx.get(v.tripId) : undefined;
  const tu = v.tripId ? state.tripUpdates.get(v.tripId) : undefined;
  const upcoming: any[] = [];
  let trip: any = null;
  let shape: Feature<LineString> | null = null;
  if (S && ti !== undefined) {
    const p = S.tPattern[ti], si = S.tShape[ti];
    const route = S.routes[S.tRoute[ti]];
    trip = { tripId: v.tripId, routeId: route.routeId, headsign: S.headsigns[S.tHeadsign[ti]], directionId: S.tDir[ti], shapeId: si >= 0 ? S.shapeIds[si] : null, startDate: tu?.startDate, startTime: tu?.startTime };
    if (si >= 0) shape = shapeFeature(S, si, route.color);
    if (p >= 0) {
      const day = dayStart(serviceDateFor(S, ti, now, tu?.startDate));
      const start = day + S.tStart[ti];
      const n = patternLen(S, p);
      const from = Math.max(0, (v.stopSequence ?? tu?.stus.find((u) => u.seq)?.seq ?? 1) - 1);
      for (let k = from; k < n; k++) {
        const st = S.stops[patternStop(S, p, k)];
        const off = stopOffsets(S, ti, k);
        const { delay, stu } = delayAt(tu, k + 1, false);
        const dArr = stu ? stu.arrDelay ?? stu.depDelay : delay, dDep = stu ? stu.depDelay ?? stu.arrDelay : delay;
        upcoming.push({
          stopId: st.stopId, stopName: st.name, lon: st.lon, lat: st.lat, stopSequence: k + 1,
          arrivalTime: stu?.arrTime ?? (dArr !== undefined ? start + off.arr + dArr : start + off.arr),
          departureTime: k === n - 1 ? null : stu?.depTime ?? (dDep !== undefined ? start + off.dep + dDep : start + off.dep),
          delaySeconds: dArr ?? null, scheduledTime: start + off.arr, realtime: dArr !== undefined, skipped: stu?.rel === 'SKIPPED' || undefined,
        });
      }
    }
  } else if (tu) {
    // trip not in static GTFS (added/other feed version): list RT stop updates only
    for (const u of tu.stus) {
      const st = S && u.stopId ? S.stops[S.stopIdx.get(u.stopId) ?? -1] : undefined;
      upcoming.push({
        stopId: u.stopId, stopName: st?.name ?? u.stopId, lon: st?.lon ?? null, lat: st?.lat ?? null, stopSequence: u.seq ?? null,
        arrivalTime: u.arrTime ?? null, departureTime: u.depTime ?? null, delaySeconds: u.arrDelay ?? u.depDelay ?? null,
        scheduledTime: u.arrTime && u.arrDelay !== undefined ? u.arrTime - u.arrDelay : null, realtime: true,
      });
    }
    trip = { tripId: tu.tripId, routeId: tu.routeId ?? v.routeId, headsign: v.headsign ?? null, directionId: v.directionId ?? null, shapeId: null };
  }
  if (!shape && S && v.routeId) shape = routeShapes(S, v.routeId, v.directionId).features[0] ?? null;
  return { vehicle: f, trip, upcoming, shape };
}

export function shapeFeature(S: StaticData, si: number, color?: string): Feature<LineString> {
  const c = S.shapeCoords[si];
  const coordinates: [number, number][] = [];
  for (let i = 0; i < c.length; i += 2) coordinates.push([c[i], c[i + 1]]);
  const r = S.routes[S.shapeRoute[si]];
  return { type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { routeId: r?.routeId, shapeId: S.shapeIds[si], directionId: S.shapeDir[si], color: color ?? r?.color, trips: S.shapeTrips[si] } };
}

export function routeShapes(S: StaticData, routeId: string, directionId?: number): FeatureCollection<LineString> {
  const r = routeFor(S, routeId);
  const ri = r ? S.routeIdx.get(r.routeId)! : -1;
  const sis: number[] = [];
  S.shapeRoute.forEach((x, si) => { if (x === ri && (directionId === undefined || S.shapeDir[si] === directionId)) sis.push(si); });
  sis.sort((a, b) => S.shapeTrips[b] - S.shapeTrips[a]);
  // many shapes (esp. rail) are geometric duplicates under different ids: keep the most-used of each
  const seen = new Set<string>();
  const uniq = sis.filter((si) => {
    const c = S.shapeCoords[si], m = (c.length >> 2) << 1;
    const k = `${S.shapeDir[si]}|${c.length}|${c[0]},${c[1]}|${c[m]},${c[m + 1]}|${c[c.length - 2]},${c[c.length - 1]}`;
    return !seen.has(k) && !!seen.add(k);
  });
  return { type: 'FeatureCollection', features: uniq.map((si) => shapeFeature(S, si, r?.color)) };
}

export function departures(S: StaticData, stopI: number, limit = 20, windowSec = 5400) {
  const now = Math.floor(Date.now() / 1000);
  const today = ymdOf(now);
  const days = [ymdAdd(today, -1), today].map((d) => ({ d, base: dayStart(d) }));
  const stopSet = [stopI, ...(S.children.get(stopI) ?? [])];
  const out: any[] = [];
  for (const si of stopSet) {
    const pp = S.stopPatterns.get(si) ?? [];
    for (let j = 0; j < pp.length; j += 2) {
      const p = pp[j], pos = pp[j + 1];
      if (pos === patternLen(S, p) - 1) continue; // terminating here: no departure
      for (const ti of S.patternTrips[p]) {
        for (const { d, base } of days) {
          if (!tripActiveOn(S, ti, d)) continue;
          const sched = base + S.tStart[ti] + stopOffsets(S, ti, pos).dep;
          if (sched < now - 3600 || sched > now + windowSec) continue;
          const tripId = S.tripIds[ti];
          const tu = state.tripUpdates.get(tripId);
          if (tu?.startDate && Number(tu.startDate) !== d) continue;
          const veh = state.byTrip.get(tripId);
          if (veh?.properties.stopSequence && veh.properties.stopSequence > pos + 1) continue; // vehicle already past this stop
          const { delay, stu, passed } = delayAt(tu, pos + 1, true);
          if (passed) continue;
          if (stu?.rel === 'SKIPPED') continue;
          const time = stu?.depTime ?? stu?.arrTime ?? sched + (delay ?? 0);
          if (time < now - 30 || time > now + windowSec) continue;
          const r = S.routes[S.tRoute[ti]];
          out.push({
            tripId, routeId: r.routeId, routeShortName: r.shortName, routeLongName: r.longName, routeColor: r.color, routeTextColor: r.textColor, mode: r.mode,
            headsign: S.headsigns[S.tHeadsign[ti]], directionId: S.tDir[ti], stopId: S.stops[si].stopId, platform: S.stops[si].platform,
            time, scheduledTime: sched, delaySeconds: delay ?? null, realtime: !!tu && delay !== undefined, canceled: tu?.rel === 'CANCELED' || undefined,
            vehicleId: veh?.properties.id ?? tu?.vehicleId,
          });
        }
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out.slice(0, limit);
}

export function stats() {
  const vehicles = { total: state.vehicles.length, bus: 0, rail: 0, ferry: 0, tram: 0, other: 0 };
  let n = 0, onTime = 0, sum = 0, late = 0, early = 0;
  const ds: number[] = [];
  for (const f of state.vehicles) {
    vehicles[f.properties.mode]++;
    const d = f.properties.delaySeconds;
    if (typeof d === 'number') { n++; sum += d; ds.push(d); if (Math.abs(d) <= 180) onTime++; else if (d > 0) late++; else early++; }
  }
  ds.sort((a, b) => a - b);
  return {
    feedTimestamp: state.feedTimestamp, vehicles,
    onTimePct: n ? Math.round((onTime / n) * 1000) / 10 : null, avgDelaySeconds: n ? Math.round(sum / n) : null, medianDelaySeconds: n ? ds[n >> 1] : null, vehiclesWithDelay: n, late, early,
    alerts: state.alerts.length, activeAlerts: state.alerts.filter((a) => a.active).length, tripUpdates: state.tripUpdates.size,
    lastPollOk: state.lastOk ? new Date(state.lastOk).toISOString() : null, lastError: state.lastError || null,
  };
}
