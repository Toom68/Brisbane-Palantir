// Loads the derived GTFS files written by scripts/gtfs/build.ts into compact in-memory indexes.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { dataPath } from '../../lib/paths.ts';
import type { TransitMode } from '../../../../shared/types.ts';

export const gtfsPath = (f: string) => dataPath('gtfs', f);
export const DERIVED = ['meta.json', 'routes.json', 'stops.geojson.gz', 'network.geojson.gz', 'shapes.json.gz', 'schedule.json.gz'];
export const hasDerived = () => DERIVED.every((f) => fs.existsSync(gtfsPath(f)));

export interface RouteInfo {
  routeId: string;
  shortName: string;
  longName: string;
  type: number;
  mode: TransitMode;
  color: string;
  textColor: string;
  url?: string;
  tripCount: number;
}
export interface StopInfo {
  stopId: string;
  name: string;
  code?: string;
  lon: number;
  lat: number;
  parentStation?: string;
  locationType: number;
  platform?: string;
  modes: TransitMode[];
  mode: TransitMode;
}

// Brisbane is UTC+10 all year (no DST), so GTFS service days start at 00:00+10:00.
const TZ = 36000;
export const dayStart = (ymd: number) => Date.UTC(Math.floor(ymd / 10000), (Math.floor(ymd / 100) % 100) - 1, ymd % 100) / 1000 - TZ;
export const ymdOf = (unix: number) => {
  const d = new Date((unix + TZ) * 1000);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
};
export const ymdAdd = (ymd: number, days: number) => ymdOf(dayStart(ymd) + days * 86400 + 3600);

export interface StaticData {
  meta: any;
  routes: RouteInfo[];
  routeIdx: Map<string, number>;
  routeByKey: Map<string, number>; // route_id without the "-<version>" suffix → route (RT feeds sometimes lag the static feed)
  stops: StopInfo[];
  stopIdx: Map<string, number>;
  children: Map<number, number[]>;
  stopsGz: Buffer;
  networkGz: Buffer;
  network: any; // parsed FeatureCollection (for filtered variants)
  shapeIds: string[];
  shapeIdx: Map<string, number>;
  shapeCoords: number[][]; // flat lon,lat
  shapeRoute: number[];
  shapeDir: number[];
  shapeTrips: number[];
  // trips (columnar)
  tripIds: string[];
  tripIdx: Map<string, number>;
  tRoute: Int32Array;
  tService: Int32Array;
  tHeadsign: Int32Array;
  tDir: Int8Array;
  tShape: Int32Array;
  tPattern: Int32Array;
  tTiming: Int32Array;
  tStart: Int32Array;
  headsigns: string[];
  serviceDates: Set<number>[];
  patOff: Int32Array;
  patFlat: Int32Array;
  timOff: Int32Array;
  timFlat: Int32Array;
  stopPatterns: Map<number, number[]>; // stop → flat [pattern, pos, pattern, pos, ...]
  patternTrips: Int32Array[]; // pattern → trip indices
}

const gunzipJson = (f: string) => JSON.parse(zlib.gunzipSync(fs.readFileSync(gtfsPath(f))).toString('utf8'));

export function loadStatic(): StaticData {
  const meta = JSON.parse(fs.readFileSync(gtfsPath('meta.json'), 'utf8'));
  const routes: RouteInfo[] = JSON.parse(fs.readFileSync(gtfsPath('routes.json'), 'utf8'));
  const routeIdx = new Map(routes.map((r, i) => [r.routeId, i]));
  const routeByKey = new Map<string, number>();
  routes.forEach((r, i) => routeByKey.set(r.routeId.replace(/-\d+$/, ''), i));

  const stopsGz = fs.readFileSync(gtfsPath('stops.geojson.gz'));
  const stopsFc = JSON.parse(zlib.gunzipSync(stopsGz).toString('utf8'));
  const stops: StopInfo[] = stopsFc.features.map((f: any) => {
    const { routes: _r, zone: _z, ...p } = f.properties;
    return { ...p, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] };
  });
  const stopIdx = new Map(stops.map((s, i) => [s.stopId, i]));
  const children = new Map<number, number[]>();
  stops.forEach((s, i) => {
    const p = s.parentStation ? stopIdx.get(s.parentStation) : undefined;
    if (p !== undefined) children.set(p, [...(children.get(p) ?? []), i]);
  });

  const networkGz = fs.readFileSync(gtfsPath('network.geojson.gz'));
  const network = JSON.parse(zlib.gunzipSync(networkGz).toString('utf8'));
  const sh = gunzipJson('shapes.json.gz');
  const sc = gunzipJson('schedule.json.gz');
  if (sc.stopIds.length !== stops.length) throw new Error('schedule/stops mismatch — rebuild GTFS');

  const t = sc.trips;
  const tPattern = Int32Array.from(t.pattern as number[]);
  const patOff = Int32Array.from(sc.patterns.off as number[]);
  const patFlat = Int32Array.from(sc.patterns.flat as number[]);
  const nPat = patOff.length - 1;
  // pattern → trips, stop → (pattern, pos)
  const counts = new Int32Array(nPat);
  for (const p of tPattern) if (p >= 0) counts[p]++;
  const patternTrips = Array.from(counts, (n) => new Int32Array(n));
  const fill = new Int32Array(nPat);
  tPattern.forEach((p, i) => { if (p >= 0) patternTrips[p][fill[p]++] = i; });
  const stopPatterns = new Map<number, number[]>();
  for (let p = 0; p < nPat; p++)
    for (let k = patOff[p]; k < patOff[p + 1]; k++) {
      const s = patFlat[k];
      let a = stopPatterns.get(s);
      if (!a) stopPatterns.set(s, (a = []));
      a.push(p, k - patOff[p]);
    }

  return {
    meta, routes, routeIdx, routeByKey, stops, stopIdx, children, stopsGz, networkGz, network,
    shapeIds: sh.ids, shapeIdx: new Map((sh.ids as string[]).map((id, i) => [id, i])), shapeCoords: sh.coords, shapeRoute: sh.route, shapeDir: sh.dir, shapeTrips: sh.trips,
    tripIds: t.id, tripIdx: new Map((t.id as string[]).map((id, i) => [id, i])),
    tRoute: Int32Array.from(t.route), tService: Int32Array.from(t.service), tHeadsign: Int32Array.from(t.headsign), tDir: Int8Array.from(t.dir),
    tShape: Int32Array.from(t.shape), tPattern, tTiming: Int32Array.from(t.timing), tStart: Int32Array.from(t.start),
    headsigns: sc.headsigns, serviceDates: (sc.serviceDates as number[][]).map((d) => new Set(d)),
    patOff, patFlat, timOff: Int32Array.from(sc.timings.off), timFlat: Int32Array.from(sc.timings.flat), stopPatterns, patternTrips,
  };
}

// ---- schedule helpers ----
export const patternLen = (S: StaticData, p: number) => S.patOff[p + 1] - S.patOff[p];
export const patternStop = (S: StaticData, p: number, pos: number) => S.patFlat[S.patOff[p] + pos];
// Scheduled departure/arrival offsets (seconds after the trip's first departure) at position `pos`.
export function stopOffsets(S: StaticData, trip: number, pos: number): { arr: number; dep: number } {
  const ti = S.tTiming[trip], p = S.tPattern[trip];
  const base = S.timOff[ti], n = patternLen(S, p), end = S.timOff[ti + 1];
  const dep = S.timFlat[base + pos];
  let arr = dep;
  for (let k = base + n; k < end; k += 2) if (S.timFlat[k] === pos) { arr = S.timFlat[k + 1]; break; }
  return { arr, dep };
}
export const tripActiveOn = (S: StaticData, trip: number, ymd: number) => S.serviceDates[S.tService[trip]]?.has(ymd) ?? false;

// Pick the service date of a running trip (today or yesterday for after-midnight services).
export function serviceDateFor(S: StaticData, trip: number, now: number, startDate?: string): number {
  if (startDate && /^\d{8}$/.test(startDate)) return Number(startDate);
  const today = ymdOf(now);
  const p = S.tPattern[trip];
  for (const d of [today, ymdAdd(today, -1)]) {
    if (!tripActiveOn(S, trip, d)) continue;
    const start = dayStart(d) + S.tStart[trip];
    const end = start + (p >= 0 ? stopOffsets(S, trip, patternLen(S, p) - 1).arr : 0);
    if (start - 3600 <= now && end + 3 * 3600 >= now) return d;
  }
  return today;
}

export function routeFor(S: StaticData | null, routeId?: string): RouteInfo | undefined {
  if (!S || !routeId) return undefined;
  const i = S.routeIdx.get(routeId) ?? S.routeByKey.get(routeId.replace(/-\d+$/, ''));
  return i === undefined ? undefined : S.routes[i];
}
