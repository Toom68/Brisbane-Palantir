// TransLink SEQ GTFS harvester: downloads SEQ_GTFS.zip and stream-parses it (never extracting to disk)
// into compact derived files under data/gtfs/ consumed by server/src/providers/transit.
//   npm run harvest:gtfs [-- --force] [-- --keep-zip]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import yauzl from 'yauzl';
import { parse } from 'csv-parse';

export const GTFS_URL = 'https://gtfsrt.api.translink.com.au/GTFS/SEQ_GTFS.zip';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const GTFS_DIR = path.join(process.env.DATA_DIR ?? path.join(ROOT, 'data'), 'gtfs');
const out = (f: string) => path.join(GTFS_DIR, f);
export const DERIVED = ['meta.json', 'routes.json', 'stops.geojson.gz', 'network.geojson.gz', 'shapes.json.gz', 'schedule.json.gz'];

type Mode = 'bus' | 'rail' | 'ferry' | 'tram' | 'other';
export const modeOf = (t: number): Mode =>
  t === 3 || (t >= 700 && t < 800) || t === 200 ? 'bus'
  : t === 1 || t === 2 || (t >= 100 && t < 200) || (t >= 400 && t < 500) ? 'rail'
  : t === 4 || (t >= 1000 && t < 1300) ? 'ferry'
  : t === 0 || (t >= 900 && t < 1000) ? 'tram'
  : 'other';
const DEFAULT_COLOR: Record<Mode, string> = { bus: '#E463A4', rail: '#2C7FB8', ferry: '#41AB5D', tram: '#FDB913', other: '#888888' };

const log = (...a: unknown[]) => console.log('[gtfs]', ...a);
const r5 = (n: number) => Math.round(n * 1e5) / 1e5;
const secs = (t: string) => {
  const [h, m, s] = t.split(':').map(Number);
  return h * 3600 + m * 60 + (s || 0);
};

// ---------- download ----------
async function download(force: boolean): Promise<{ changed: boolean; etag?: string; lastModified?: string }> {
  fs.mkdirSync(GTFS_DIR, { recursive: true });
  let meta: any = {};
  try { meta = JSON.parse(fs.readFileSync(out('meta.json'), 'utf8')); } catch {}
  const haveDerived = DERIVED.every((f) => fs.existsSync(out(f)));
  const zip = out('SEQ_GTFS.zip');
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (BrisbaneSentinel/1.0)' };
  if (!force && haveDerived) {
    if (meta.etag) headers['if-none-match'] = meta.etag;
    if (meta.lastModified) headers['if-modified-since'] = meta.lastModified;
  }
  const res = await fetch(GTFS_URL, { headers, signal: AbortSignal.timeout(300_000) });
  const etag = res.headers.get('etag') ?? undefined;
  const lastModified = res.headers.get('last-modified') ?? undefined;
  if (res.status === 304 || (!force && haveDerived && etag && etag === meta.etag)) {
    res.body?.cancel().catch(() => {});
    return { changed: false, etag, lastModified };
  }
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${GTFS_URL}`);
  log(`downloading ${GTFS_URL} (${res.headers.get('content-length') ?? '?'} bytes, last-modified ${lastModified})`);
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(zip + '.tmp'));
  fs.renameSync(zip + '.tmp', zip);
  return { changed: true, etag, lastModified };
}

// ---------- zip streaming ----------
type Row = (r: string[]) => void;
function openZip(file: string): Promise<{ zip: yauzl.ZipFile; entries: Map<string, yauzl.Entry> }> {
  return new Promise((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return reject(err);
      const entries = new Map<string, yauzl.Entry>();
      zip.on('entry', (e: yauzl.Entry) => { entries.set(path.basename(e.fileName), e); zip.readEntry(); });
      zip.on('end', () => resolve({ zip, entries }));
      zip.on('error', reject);
      zip.readEntry();
    }),
  );
}
// Stream a CSV member, calling onRow with (row, colIndex) — header resolved to a name->index lookup.
async function eachRow(z: { zip: yauzl.ZipFile; entries: Map<string, yauzl.Entry> }, name: string, onRow: (r: string[], c: (k: string) => number) => void) {
  const e = z.entries.get(name);
  if (!e) { log(`missing ${name}`); return 0; }
  const stream = await new Promise<Readable>((res, rej) => z.zip.openReadStream(e, (err, s) => (err || !s ? rej(err) : res(s))));
  const parser = stream.pipe(parse({ bom: true, relax_column_count: true, skip_empty_lines: true }));
  let idx: Map<string, number> | undefined;
  const c = (k: string) => idx!.get(k) ?? -1;
  let n = 0;
  for await (const r of parser as AsyncIterable<string[]>) {
    if (!idx) { idx = new Map(r.map((h, i) => [h.trim(), i])); continue; }
    onRow(r, c);
    n++;
  }
  return n;
}

// Douglas–Peucker on flat [lon,lat,...] arrays (planar, tolerance in degrees).
export function simplify(pts: number[], tol: number): number[] {
  const n = pts.length / 2;
  if (n <= 2) return pts.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const t2 = tol * tol;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = pts[a * 2], ay = pts[a * 2 + 1], bx = pts[b * 2], by = pts[b * 2 + 1];
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let maxD = -1, maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const px = pts[i * 2], py = pts[i * 2 + 1];
      let t = len2 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx - px, ey = ay + t * dy - py, d = ex * ex + ey * ey;
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > t2) { keep[maxI] = 1; stack.push([a, maxI], [maxI, b]); }
  }
  const o: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) o.push(r5(pts[i * 2]), r5(pts[i * 2 + 1]));
  return o;
}
const toCoords = (flat: number[]) => {
  const c: [number, number][] = [];
  for (let i = 0; i < flat.length; i += 2) c.push([flat[i], flat[i + 1]]);
  return c;
};
const writeGz = (f: string, data: unknown) => {
  const buf = zlib.gzipSync(JSON.stringify(data), { level: 9 });
  fs.writeFileSync(out(f) + '.tmp', buf);
  return buf.length;
};

// ---------- build ----------
export async function buildFromZip(zipFile: string, info: { etag?: string; lastModified?: string } = {}) {
  const t0 = Date.now();
  const z = await openZip(zipFile);
  try {
    // routes
    const routes: { routeId: string; shortName: string; longName: string; type: number; mode: Mode; color: string; textColor: string; url?: string }[] = [];
    await eachRow(z, 'routes.txt', (r, c) => {
      const type = Number(r[c('route_type')]);
      const mode = modeOf(type);
      const col = r[c('route_color')]?.trim(), txt = r[c('route_text_color')]?.trim();
      routes.push({
        routeId: r[c('route_id')], shortName: r[c('route_short_name')] ?? '', longName: r[c('route_long_name')] ?? '',
        type, mode, color: col ? `#${col.toUpperCase()}` : DEFAULT_COLOR[mode], textColor: txt ? `#${txt.toUpperCase()}` : '#FFFFFF',
        url: r[c('route_url')] || undefined,
      });
    });
    const routeIdx = new Map(routes.map((r, i) => [r.routeId, i]));

    // calendar → active dates per service (yyyymmdd ints)
    const services: string[] = [];
    const svcIdx = new Map<string, number>();
    const svc = (id: string) => { let i = svcIdx.get(id); if (i === undefined) { i = services.length; services.push(id); svcIdx.set(id, i); } return i; };
    const dates = new Map<number, Set<number>>();
    const ymd = (d: Date) => d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    const parseYmd = (s: string) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
    const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    await eachRow(z, 'calendar.txt', (r, c) => {
      const s = svc(r[c('service_id')]);
      const set = dates.get(s) ?? new Set<number>();
      dates.set(s, set);
      const end = parseYmd(r[c('end_date')]);
      for (let d = parseYmd(r[c('start_date')]); d <= end; d = new Date(d.getTime() + 86400000))
        if (r[c(DAYS[d.getUTCDay()])] === '1') set.add(ymd(d));
    });
    await eachRow(z, 'calendar_dates.txt', (r, c) => {
      const s = svc(r[c('service_id')]);
      const set = dates.get(s) ?? new Set<number>();
      dates.set(s, set);
      const d = Number(r[c('date')]);
      if (r[c('exception_type')] === '1') set.add(d); else set.delete(d);
    });

    // stops
    type Stop = { id: string; code: string; name: string; lat: number; lon: number; loc: number; parent: string; platform: string; zone: string; routes: Set<number> };
    const stops: Stop[] = [];
    await eachRow(z, 'stops.txt', (r, c) => {
      stops.push({
        id: r[c('stop_id')], code: r[c('stop_code')] ?? '', name: r[c('stop_name')] ?? '', lat: Number(r[c('stop_lat')]), lon: Number(r[c('stop_lon')]),
        loc: Number(r[c('location_type')] || 0), parent: r[c('parent_station')] ?? '', platform: r[c('platform_code')] ?? '', zone: r[c('zone_id')] ?? '', routes: new Set(),
      });
    });
    const stopIdx = new Map(stops.map((s, i) => [s.id, i]));

    // trips
    const T = { id: [] as string[], route: [] as number[], service: [] as number[], headsign: [] as number[], dir: [] as number[], shape: [] as number[] };
    const headsigns: string[] = [], hsIdx = new Map<string, number>();
    const shapeIds: string[] = [], shIdx = new Map<string, number>();
    const tripIdx = new Map<string, number>();
    await eachRow(z, 'trips.txt', (r, c) => {
      const ri = routeIdx.get(r[c('route_id')]);
      if (ri === undefined) return;
      const hs = r[c('trip_headsign')] ?? '';
      let h = hsIdx.get(hs); if (h === undefined) { h = headsigns.length; headsigns.push(hs); hsIdx.set(hs, h); }
      const shId = r[c('shape_id')] ?? '';
      let sh = -1;
      if (shId) { sh = shIdx.get(shId) ?? -1; if (sh < 0) { sh = shapeIds.length; shapeIds.push(shId); shIdx.set(shId, sh); } }
      tripIdx.set(r[c('trip_id')], T.id.length);
      T.id.push(r[c('trip_id')]); T.route.push(ri); T.service.push(svc(r[c('service_id')]));
      T.headsign.push(h); T.dir.push(Number(r[c('direction_id')] || 0)); T.shape.push(sh);
    });
    log(`routes ${routes.length}, stops ${stops.length}, trips ${T.id.length}, services ${services.length}`);

    // stop_times → per-trip deduplicated stop pattern + timing pattern + start second
    const nT = T.id.length;
    const tPattern = new Int32Array(nT).fill(-1), tTiming = new Int32Array(nT).fill(-1), tStart = new Int32Array(nT);
    const patterns: number[][] = [], patIdx = new Map<string, number>();
    const timings: number[][] = [], timIdx = new Map<string, number>();
    let cur = -2, curStops: number[] = [], curArr: number[] = [], curDep: number[] = [], curSeq: number[] = [];
    let nonSeq = 0;
    const flush = () => {
      if (cur < 0 || !curStops.length) return;
      // order by stop_sequence (normally already ordered)
      if (curSeq.some((s, i) => i && s < curSeq[i - 1])) {
        const o = curSeq.map((_, i) => i).sort((a, b) => curSeq[a] - curSeq[b]);
        [curStops, curArr, curDep, curSeq] = [o.map((i) => curStops[i]), o.map((i) => curArr[i]), o.map((i) => curDep[i]), o.map((i) => curSeq[i])];
      }
      if (curSeq.some((s, i) => s !== i + 1)) nonSeq++;
      const pk = curStops.join(',');
      let p = patIdx.get(pk); if (p === undefined) { p = patterns.length; patterns.push(curStops); patIdx.set(pk, p); }
      const start = curDep[0];
      // timing = departure offsets; arrival offsets appended only where they differ: [dep0..depN-1, (i, arrOff)*]
      const tm = curDep.map((d) => d - start);
      curArr.forEach((a, i) => { if (a !== curDep[i]) tm.push(i, a - start); });
      const tk = tm.join(',');
      let ti = timIdx.get(tk); if (ti === undefined) { ti = timings.length; timings.push(tm); timIdx.set(tk, ti); }
      tPattern[cur] = p; tTiming[cur] = ti; tStart[cur] = start;
    };
    let curId = '';
    const nst = await eachRow(z, 'stop_times.txt', (r, c) => {
      const id = r[c('trip_id')];
      if (id !== curId) {
        flush();
        curId = id; cur = tripIdx.get(id) ?? -1;
        curStops = []; curArr = []; curDep = []; curSeq = [];
        if (cur >= 0 && tPattern[cur] >= 0) throw new Error(`stop_times not grouped by trip (${id})`);
      }
      if (cur < 0) return;
      const si = stopIdx.get(r[c('stop_id')]);
      if (si === undefined) return;
      const arr = r[c('arrival_time')], dep = r[c('departure_time')];
      const a = arr ? secs(arr) : dep ? secs(dep) : NaN, d = dep ? secs(dep) : a;
      curStops.push(si); curArr.push(a); curDep.push(d); curSeq.push(Number(r[c('stop_sequence')]));
    });
    flush();
    log(`stop_times ${nst} rows → patterns ${patterns.length}, timings ${timings.length}, non-1..n sequences ${nonSeq}`);
    if (nonSeq) log('WARNING: some trips have stop_sequence not equal to 1..n; server maps sequences by position');

    // stop → routes served (via patterns)
    const patRoutes = patterns.map(() => new Set<number>());
    const shapeTrips = new Map<number, Map<string, number>>(); // shape → "route|dir" → trip count
    for (let i = 0; i < nT; i++) {
      if (tPattern[i] >= 0) patRoutes[tPattern[i]].add(T.route[i]);
      if (T.shape[i] >= 0) {
        const m = shapeTrips.get(T.shape[i]) ?? new Map<string, number>();
        shapeTrips.set(T.shape[i], m);
        const k = `${T.route[i]}|${T.dir[i]}`;
        m.set(k, (m.get(k) ?? 0) + 1);
      }
    }
    patterns.forEach((p, pi) => p.forEach((si) => patRoutes[pi].forEach((ri) => stops[si].routes.add(ri))));
    for (const s of stops) if (s.parent) { const p = stopIdx.get(s.parent); if (p !== undefined) s.routes.forEach((ri) => stops[p].routes.add(ri)); }

    // shapes
    const rawShapes = new Map<string, { seq: number; lon: number; lat: number }[]>();
    await eachRow(z, 'shapes.txt', (r, c) => {
      const id = r[c('shape_id')];
      if (!shIdx.has(id)) return;
      let a = rawShapes.get(id); if (!a) rawShapes.set(id, (a = []));
      a.push({ seq: Number(r[c('shape_pt_sequence')]), lon: Number(r[c('shape_pt_lon')]), lat: Number(r[c('shape_pt_lat')]) });
    });
    const fineShapes: number[][] = shapeIds.map(() => []);
    const coarseShapes: number[][] = shapeIds.map(() => []);
    let rawPts = 0, finePts = 0;
    for (const [id, pts] of rawShapes) {
      pts.sort((a, b) => a.seq - b.seq);
      const flat: number[] = [];
      for (const p of pts) flat.push(p.lon, p.lat);
      rawPts += pts.length;
      const i = shIdx.get(id)!;
      fineShapes[i] = simplify(flat, 0.00001); // ~1 m
      coarseShapes[i] = simplify(flat, 0.00005); // ~5 m for the network overview
      finePts += fineShapes[i].length / 2;
    }
    rawShapes.clear();
    log(`shapes ${shapeIds.length}: ${rawPts} pts → ${finePts} (fine)`);

    // per-shape dominant route/direction
    const shapeRoute = shapeIds.map((_, si) => {
      let best = '', bc = -1;
      for (const [k, n] of shapeTrips.get(si) ?? []) if (n > bc) { best = k; bc = n; }
      const [ri, dir] = best.split('|').map(Number);
      return { route: best ? ri : -1, dir: best ? dir : 0, trips: bc };
    });

    // network: per route+direction, the most-used shape plus any other shape covering a distinct extent
    const netFeatures: any[] = [];
    const byRD = new Map<string, number[]>();
    shapeRoute.forEach((s, si) => { if (s.route >= 0) { const k = `${s.route}|${s.dir}`; byRD.set(k, [...(byRD.get(k) ?? []), si]); } });
    for (const [k, sis] of byRD) {
      const [ri, dir] = k.split('|').map(Number);
      sis.sort((a, b) => shapeRoute[b].trips - shapeRoute[a].trips);
      const r = routes[ri];
      const main = coarseShapes[sis[0]];
      // add variants only if they are notably longer than the main shape (e.g. extended services)
      const chosen = [sis[0], ...sis.slice(1).filter((si) => coarseShapes[si].length > main.length * 1.3)].slice(0, 3);
      for (const si of chosen) {
        if (coarseShapes[si].length < 4) continue;
        netFeatures.push({
          type: 'Feature', geometry: { type: 'LineString', coordinates: toCoords(coarseShapes[si]) },
          properties: { routeId: r.routeId, shortName: r.shortName, longName: r.longName, mode: r.mode, color: r.color, directionId: dir, shapeId: shapeIds[si] },
        });
      }
    }
    // draw rail/ferry/tram above buses: order bus first
    const order: Record<Mode, number> = { other: 0, bus: 1, ferry: 2, tram: 3, rail: 4 };
    netFeatures.sort((a, b) => order[a.properties.mode as Mode] - order[b.properties.mode as Mode]);

    // stops geojson
    const stopFeatures = stops.map((s) => {
      const rs = [...s.routes].map((ri) => routes[ri]);
      const modes = [...new Set(rs.map((r) => r.mode))];
      return {
        type: 'Feature', geometry: { type: 'Point', coordinates: [r5(s.lon), r5(s.lat)] },
        properties: {
          stopId: s.id, name: s.name, code: s.code || undefined, parentStation: s.parent || undefined, locationType: s.loc,
          platform: s.platform || undefined, zone: s.zone || undefined, modes, mode: modes.includes('rail') ? 'rail' : modes.includes('tram') ? 'tram' : modes.includes('ferry') ? 'ferry' : modes[0] ?? 'other',
          routes: [...new Set(rs.map((r) => r.shortName))].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', '),
        },
      };
    });

    // feed validity
    let feedStart = '', feedEnd = '';
    await eachRow(z, 'feed_info.txt', (r, c) => { feedStart = r[c('feed_start_date')]; feedEnd = r[c('feed_end_date')]; });

    // write
    const sizes: Record<string, number> = {};
    const routesOut = routes.map((r) => ({ ...r, tripCount: 0 }));
    for (let i = 0; i < nT; i++) routesOut[T.route[i]].tripCount++;
    fs.writeFileSync(out('routes.json') + '.tmp', JSON.stringify(routesOut));
    sizes['routes.json'] = fs.statSync(out('routes.json') + '.tmp').size;
    sizes['stops.geojson.gz'] = writeGz('stops.geojson.gz', { type: 'FeatureCollection', features: stopFeatures });
    sizes['network.geojson.gz'] = writeGz('network.geojson.gz', { type: 'FeatureCollection', features: netFeatures });
    sizes['shapes.json.gz'] = writeGz('shapes.json.gz', {
      ids: shapeIds, coords: fineShapes, route: shapeRoute.map((s) => s.route), dir: shapeRoute.map((s) => s.dir), trips: shapeRoute.map((s) => s.trips),
    });
    const flatten = (arrs: number[][]) => {
      const off = [0];
      const flat: number[] = [];
      for (const a of arrs) { for (const v of a) flat.push(v); off.push(flat.length); }
      return { off, flat };
    };
    const svcDates = services.map((_, i) => [...(dates.get(i) ?? [])].sort((a, b) => a - b));
    sizes['schedule.json.gz'] = writeGz('schedule.json.gz', {
      stopIds: stops.map((s) => s.id), services, serviceDates: svcDates, headsigns, shapeIds,
      patterns: flatten(patterns), timings: flatten(timings),
      trips: { ...T, pattern: Array.from(tPattern), timing: Array.from(tTiming), start: Array.from(tStart) },
    });
    const meta = {
      source: GTFS_URL, etag: info.etag, lastModified: info.lastModified, builtAt: new Date().toISOString(), feedStart, feedEnd,
      counts: { routes: routes.length, stops: stops.length, trips: nT, patterns: patterns.length, timings: timings.length, shapes: shapeIds.length, networkFeatures: netFeatures.length },
      sizes,
    };
    fs.writeFileSync(out('meta.json') + '.tmp', JSON.stringify(meta, null, 1));
    for (const f of DERIVED) fs.renameSync(out(f) + '.tmp', out(f)); // swap atomically-ish once everything succeeded
    log(`built in ${((Date.now() - t0) / 1000).toFixed(1)}s`, sizes);
    return meta;
  } finally {
    z.zip.close();
  }
}

export async function build({ force = false, keepZip = false } = {}) {
  const dl = await download(force);
  const zip = out('SEQ_GTFS.zip');
  if (!dl.changed) { log('GTFS unchanged (etag/last-modified) — skipping build; use --force to rebuild'); return null; }
  const meta = await buildFromZip(zip, dl);
  if (!keepZip) fs.rmSync(zip, { force: true }); // derived files are all we need; save disk
  return meta;
}

const realpath = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && realpath(process.argv[1]) === realpath(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  build({ force: args.includes('--force'), keepZip: args.includes('--keep-zip') })
    .then(() => process.exit(0))
    .catch((err) => { console.error('[gtfs] build failed:', err); process.exit(1); });
}
