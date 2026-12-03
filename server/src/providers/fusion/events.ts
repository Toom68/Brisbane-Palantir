// Fused event stream: derives IntelEvents from the live snapshot + transit state, deduplicates them by stable id and
// keeps a bounded 24 h in-memory log with first-seen times (so the stream has history across polls).
//
// Severity heuristics (info < low < medium < high < critical):
//  traffic   crash: QLDTraffic priority (Low/Medium/High → low/medium/high), +1 when lanes blocked/closed or multi-vehicle;
//            hazard/flooding: priority-based, -1 if the event started > 30 days ago (long-standing closures);
//            roadworks: info (low when it closes a road and started within 24 h); special events: low (medium if closures);
//            congestion: medium (high if "long delays"). Outside the Brisbane bbox: -1.
//  transit   alert effect NO_SERVICE → high, REDUCED_SERVICE/DETOUR/SIGNIFICANT_DELAYS → medium, else low;
//            (STOP_MOVED/ACCESSIBILITY/MODIFIED → low); not-yet-active alerts → info. Route anomaly: ≥ 4 vehicles reporting and ≥ 50% > 10 min late → medium (rail: high);
//            route on-time collapse (≥ 5 vehicles, < 35% within ±3 min, avg > 5 min late) → medium. Single vehicle ≥ 20 min late (rail/ferry/
//            tram ≥ 10 min) → low, ≥ 30 min → medium. Cancelled trips today: rail ≥ 1 → medium, bus ≥ 3 → low.
//            Network on-time < 60% → medium, < 45% → high (≥ 200 vehicles reporting).
//  aviation  squawk 7500 → critical, 7700 / emergency flag → high, 7600 → medium; fixed-wing < 1,500 ft within 5 km of the
//            CBD (airborne, not on approach to BNE) → medium; helicopter airborne in Brisbane → info (low within 3 km of CBD).
//  utilities unplanned outage customers ≥ 5000 critical, ≥ 1000 high, ≥ 200 medium, ≥ 20 low, else info;
//            planned outages in progress with ≥ 50 customers → info.
//  hazard    bushfire warning level Emergency → critical, Watch and Act → high, Advice → medium, else low;
//            satellite hotspots (≤ 24 h, confidence ≥ 50) clustered per ~10 km cell → low (medium if ≥ 5 in the cell);
//            earthquakes within 300 km: M≥5 high, M≥4 medium, M≥3 low; dam spilling/at full supply → low (Wivenhoe/Somerset/North Pine → medium, ≥ 120% → high);
//            BCC stream gauge ≥ major → critical, ≥ moderate → high, ≥ minor → medium, within 0.3 m of minor → low.
//  weather   BoM warnings for SEQ: "very dangerous"/"destructive"/cyclone → critical, severe thunderstorm/severe weather/
//            major flood → high, moderate flood/fire weather/heatwave/wind → medium, minor flood/marine → low, final/cancel → info;
//            non-SEQ warnings → info. Station gust ≥ 90 km/h high, ≥ 65 medium; rain since 9am ≥ 100 mm high, ≥ 50 medium;
//            temp ≥ 40 °C medium. BCC rain gauges (cumulative mm since 9am): ≥ 100 high, ≥ 50 medium, ≥ 25 low;
//            ≥ 15 mm in ≤ 30 min → medium (≥ 30 mm → high).
//  environment air quality (SEQ): Poor → medium, Very Poor → high, Hazardous/Extremely Poor → critical.
//  health    ED (SEQ only): median wait ≥ 150 min high, ≥ 90 min or ≥ 50 waiting medium; spike (≥ 1.6× the rolling average and ≥ 25
//            waiting) → medium; facility alert → low.
//  crime     QPS divisions with ≥ 20% 12-month increase (and ≥ 500 offences) → low, ≥ 40% → medium (daily, informational).
//  system    a fused feed going down → medium (high for TransLink vehicles); recovery → info.
import type { EntityRef, IntelEvent, Severity } from '../../../../shared/types.ts';
import { type BBox, dist, inBox, inMulti } from './geo.ts';
import { G, divisionRef, routeRef } from './gazetteer.ts';
import { BRISBANE, CBD, L, type LiveEnt, SEQ, liveRef, transitState, vehicleRef } from './live.ts';
import { type Health, onHealth } from './sources.ts';

// Contract extension (optional fields): whether the source still reports the event, and when it disappeared.
export type FEvent = IntelEvent & { active?: boolean; ended?: number };

export const SEV: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];
export const sevRank = (s: Severity) => SEV.indexOf(s);
const bump = (s: Severity, d: number): Severity => SEV[Math.max(0, Math.min(4, sevRank(s) + d))];
const now = () => Math.floor(Date.now() / 1000);
const parseT = (v: unknown): number | undefined => {
  const t = typeof v === 'number' ? (v > 1e12 ? v / 1000 : v) : typeof v === 'string' ? Date.parse(v) / 1000 : NaN;
  return Number.isFinite(t) && t > 0 ? Math.floor(t) : undefined;
};

const LOG_MAX = 4000, KEEP_S = 24 * 3600;
const log = new Map<string, FEvent>();
// Events already present when fusion started (no real start time): history, not "new" — excluded from events/hour.
const baseline = new Set<string>();
let firstDerive = 0;
export let lastDerive = 0;

function ev(e: Omit<FEvent, 'time'> & { time?: number }, start?: number): Omit<FEvent, 'time'> & { start?: number } {
  return { ...e, start: start ?? e.time };
}
type Draft = ReturnType<typeof ev>;

const ent = (e: LiveEnt): EntityRef => liveRef(e);
const prio = (p?: string): Severity => (/high/i.test(p ?? '') ? 'high' : /medium/i.test(p ?? '') ? 'medium' : 'low');

function trafficEvents(out: Draft[]) {
  const t = now();
  for (const e of L.ents) {
    if (e.type !== 'incident') continue;
    const p = e.props;
    const start = parseT(p.start);
    const closed = /closed|closure|blocked/i.test(`${p.impact ?? ''}`);
    let s: Severity;
    switch (e.kind) {
      case 'crash': s = bump(prio(p.priority), (closed ? 1 : 0) + (/multi/i.test(p.event_subtype ?? '') ? 1 : 0)); s = sevRank(s) > 3 ? 'high' : s; break;
      case 'hazard': case 'flooding': s = bump(prio(p.priority), start && t - start > 30 * 86400 ? -1 : 0); break;
      case 'roadworks': s = closed && start && t - start < 86400 ? 'low' : 'info'; break;
      case 'special-event': s = closed ? 'medium' : 'low'; break;
      default: s = /long/i.test(p.delay ?? '') ? 'high' : 'medium';
    }
    if (!inBox(e.lon, e.lat, BRISBANE)) s = bump(s, -1);
    out.push(ev({
      id: `traffic:${e.id}`, category: 'traffic', severity: s, title: e.title,
      detail: [p.description, p.impact, p.delay, p.advice].filter((x) => x && x !== 'N/A').join(' · ').slice(0, 300),
      lon: e.lon, lat: e.lat, entity: ent(e), source: 'QLDTraffic', updated: parseT(p.last_updated),
    }, start));
  }
}

function transitEvents(out: Draft[]) {
  for (const w of L.warnings) {
    if (w.kind !== 'transit') continue;
    const eff = String(w.props.effect ?? '');
    const s: Severity = !w.active ? 'info' : eff === 'NO_SERVICE' ? 'high' : /REDUCED_SERVICE|DETOUR|SIGNIFICANT_DELAYS/.test(eff) ? 'medium' : 'low';
    const routes = (w.routeIds ?? []).map((id) => G.routeById.get(id)?.shortName ?? id);
    out.push(ev({
      id: `transit-alert:${w.id}`, category: 'transit', severity: s, title: w.title || 'TransLink service alert',
      detail: `${routes.length ? `Routes ${routes.slice(0, 12).join(', ')}${routes.length > 12 ? '…' : ''}. ` : ''}${String(w.props.description ?? '').slice(0, 240)}`,
      entity: { type: 'warning', id: w.id, title: w.title, subtitle: `TransLink alert · ${eff.replace(/_/g, ' ').toLowerCase() || 'notice'}` }, source: 'TransLink',
    }, w.start && w.start > 0 ? w.start : undefined));
  }
  // anomalies from the live vehicle snapshot
  const byRoute = new Map<string, { n: number; late: number; onTime: number; sum: number; mode: string; bris: number }>();
  const lateVehicles: { f: (typeof transitState.vehicles)[number]; d: number }[] = [];
  let n = 0, onTime = 0;
  for (const f of transitState.vehicles) {
    const v = f.properties, d = v.delaySeconds;
    if (typeof d !== 'number' || Math.abs(d) > 3 * 3600) continue; // ignore bogus propagated delays
    n++;
    if (Math.abs(d) <= 180) onTime++;
    if (!v.routeId) continue;
    const r = byRoute.get(v.routeId) ?? { n: 0, late: 0, onTime: 0, sum: 0, mode: v.mode, bris: 0 };
    r.n++; r.sum += d;
    if (inBox(f.geometry.coordinates[0], f.geometry.coordinates[1], BRISBANE)) r.bris++;
    if (d > 600) r.late++;
    if (Math.abs(d) <= 180) r.onTime++;
    byRoute.set(v.routeId, r);
    const fixed = v.mode !== 'bus';
    if (d >= (fixed ? 600 : 1200)) lateVehicles.push({ f, d });
  }
  for (const [routeId, r] of byRoute) {
    const route = G.routeById.get(routeId);
    const name = route ? `${route.shortName} ${route.longName}` : routeId;
    const rr = route ? routeRef(route) : { type: 'route' as const, id: routeId, title: routeId };
    const adj = r.bris * 2 >= r.n ? 0 : -1; // mostly outside Brisbane (Gold/Sunshine Coast etc.): one level lower
    if (r.n >= 4 && r.late / r.n >= 0.5)
      out.push(ev({ id: `transit-route-late:${routeId}`, category: 'transit', severity: bump(r.mode === 'rail' ? 'high' : 'medium', adj), title: `Route ${name}: ${r.late} of ${r.n} services > 10 min late`, detail: `Average delay ${Math.round(r.sum / r.n / 60)} min across ${r.n} vehicles reporting.`, entity: rr, source: 'TransLink GTFS-RT (fusion)' }));
    else if (r.n >= 5 && r.onTime / r.n < 0.35 && r.sum / r.n > 300)
      out.push(ev({ id: `transit-route-ontime:${routeId}`, category: 'transit', severity: bump('medium', adj), title: `Route ${name}: on-time running collapsed to ${Math.round((100 * r.onTime) / r.n)}%`, detail: `${r.onTime} of ${r.n} vehicles within ±3 min; average delay ${Math.round(r.sum / r.n / 60)} min.`, entity: rr, source: 'TransLink GTFS-RT (fusion)' }));
  }
  lateVehicles.sort((a, b) => b.d - a.d);
  for (const { f, d } of lateVehicles.slice(0, 20)) {
    const v = f.properties, ref = vehicleRef(f);
    out.push(ev({
      id: `transit-late:${v.tripId ?? v.id}`, category: 'transit', severity: d >= 1800 ? 'medium' : 'low', title: `${v.mode === 'rail' ? 'Train' : v.mode === 'ferry' ? 'Ferry' : v.mode === 'tram' ? 'Tram' : 'Bus'} ${v.routeShortName ?? ''} to ${v.headsign ?? '?'} running ${Math.round(d / 60)} min late`,
      detail: v.stopName ? `Next/current stop: ${v.stopName}` : undefined, lon: ref.lon, lat: ref.lat, entity: ref, source: 'TransLink GTFS-RT (fusion)',
    }));
  }
  // cancelled trips (TripUpdates schedule_relationship CANCELED)
  const cancels = new Map<string, number>();
  for (const tu of transitState.tripUpdates.values() as Iterable<any>) if (tu.rel === 'CANCELED' && tu.routeId) cancels.set(tu.routeId, (cancels.get(tu.routeId) ?? 0) + 1);
  for (const [routeId, c] of cancels) {
    const route = G.routeById.get(routeId);
    const rail = route?.mode === 'rail';
    if (!rail && c < 3) continue;
    out.push(ev({ id: `transit-cancel:${routeId}`, category: 'transit', severity: rail ? 'medium' : 'low', title: `${c} cancelled trip${c > 1 ? 's' : ''} on ${route ? `${route.shortName} ${route.longName}` : routeId}`, entity: route ? routeRef(route) : undefined, source: 'TransLink GTFS-RT (fusion)' }));
  }
  if (n >= 200) {
    const pct = (100 * onTime) / n;
    if (pct < 60) out.push(ev({ id: 'transit-network-ontime', category: 'transit', severity: pct < 45 ? 'high' : 'medium', title: `Network on-time running at ${Math.round(pct)}%`, detail: `${onTime} of ${n} vehicles within ±3 min of schedule.`, source: 'TransLink GTFS-RT (fusion)' }));
  }
}

function aviationEvents(out: Draft[]) {
  for (const e of L.ents) {
    if (e.type !== 'aircraft') continue;
    const p = e.props, sq = String(p.squawk ?? '');
    const emerg = p.emergency && p.emergency !== 'none' ? String(p.emergency) : '';
    const name = `${e.title}${p.type ? ` (${p.type})` : ''}`;
    if (sq === '7500' || sq === '7700' || sq === '7600' || emerg) {
      const s: Severity = sq === '7500' ? 'critical' : sq === '7600' && !emerg ? 'medium' : 'high';
      const what = sq === '7500' ? 'unlawful interference (7500)' : sq === '7700' ? 'general emergency (7700)' : sq === '7600' ? 'radio failure (7600)' : emerg;
      out.push(ev({ id: `aviation-emergency:${e.id}`, category: 'aviation', severity: s, title: `${name} squawking ${what}`, detail: `${p.altitude_ft ?? '?'} ft, ${p.speed_kt ?? '?'} kt, ${p.distance_nm ?? '?'} nm from Brisbane`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'ADS-B' }));
      continue;
    }
    if (p.onGround || !inBox(e.lon, e.lat, BRISBANE)) continue;
    const dCbd = dist(e.lon, e.lat, CBD[0], CBD[1]), alt = Number(p.altitude_ft);
    const nearBne = dist(e.lon, e.lat, 153.1175, -27.3842) < 12000; // Brisbane Airport approach/departure area
    if (p.helicopter) {
      const low = dCbd < 3000;
      out.push(ev({ id: `aviation-heli:${e.id}`, category: 'aviation', severity: low ? 'low' : 'info', title: `Helicopter ${name} airborne${low ? ' over the CBD' : ''}${/^POL/i.test(e.title) ? ' (police)' : /^(RSCU|LIFE|LFE|CFH)/i.test(e.title) ? ' (rescue/medical)' : ''}`, detail: `${Number.isFinite(alt) ? `${alt} ft` : 'altitude unknown'}, ${Math.round(dCbd / 100) / 10} km from CBD`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'ADS-B' }));
    } else if (Number.isFinite(alt) && alt < 1500 && dCbd < 5000 && !nearBne) {
      out.push(ev({ id: `aviation-low:${e.id}`, category: 'aviation', severity: 'medium', title: `Low-altitude aircraft ${name} over the CBD`, detail: `${alt} ft, ${Math.round(dCbd)} m from CBD`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'ADS-B' }));
    }
  }
}

function utilityEvents(out: Draft[]) {
  for (const e of L.ents) {
    if (e.type !== 'outage' || !inBox(e.lon, e.lat, SEQ)) continue;
    const p = e.props, c = Number(p.customers_affected) || 0;
    if (e.kind === 'planned-outage') {
      if (/progress/i.test(p.status ?? '') && c >= 50) out.push(ev({ id: `outage:${e.id}`, category: 'utilities', severity: 'info', title: e.title, detail: `${p.reason ?? 'Planned work'} · ${p.streets ?? ''}`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'Energex' }, parseT(p.start)));
      continue;
    }
    const s: Severity = c >= 5000 ? 'critical' : c >= 1000 ? 'high' : c >= 200 ? 'medium' : c >= 20 ? 'low' : 'info';
    out.push(ev({ id: `outage:${e.id}`, category: 'utilities', severity: s, title: `Power outage: ${p.suburbs ?? e.title} (${c.toLocaleString('en-AU')} customers)`, detail: [p.reason, p.status, p.estimated_fix && `ETR ${new Date(p.estimated_fix).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane' })}`].filter(Boolean).join(' · '), lon: e.lon, lat: e.lat, entity: ent(e), source: 'Energex' }, parseT(p.start)));
  }
}

const emaWait = new Map<string, number>();
const rainPrev = new Map<string, { t: number; v: number }>();
function hazardEvents(out: Draft[]) {
  const cells = new Map<string, LiveEnt[]>();
  for (const e of L.ents) {
    const p = e.props;
    if (e.kind === 'bushfire') {
      const w = String(p.warning_level ?? '');
      const s: Severity = /emergency/i.test(w) ? 'critical' : /watch/i.test(w) ? 'high' : /advice/i.test(w) ? 'medium' : 'low';
      out.push(ev({ id: `fire:${e.id}`, category: 'hazard', severity: inBox(e.lon, e.lat, BRISBANE) ? s : bump(s, -1), title: `Bushfire ${w || 'incident'}: ${p.locality ?? e.title}`, detail: [p.status, p.call_to_action && String(p.call_to_action).slice(0, 200)].filter(Boolean).join(' · '), lon: e.lon, lat: e.lat, entity: ent(e), source: 'QFD' }, parseT(p.started)));
    } else if (e.kind === 'hotspot') {
      if ((Number(p.hours_ago) || 0) > 24 || (Number(p.confidence_pct) || 0) < 50) continue;
      const k = `${Math.floor(e.lon * 10)},${Math.floor(e.lat * 10)}`;
      cells.set(k, [...(cells.get(k) ?? []), e]);
    } else if (e.kind === 'earthquake') {
      const m = Number(p.magnitude) || 0, d = dist(e.lon, e.lat, CBD[0], CBD[1]);
      const s: Severity | null = d <= 300e3 ? (m >= 5 ? 'high' : m >= 4 ? 'medium' : m >= 3 ? 'low' : m >= 2 ? 'info' : null) : m >= 5 ? 'low' : null;
      if (s) out.push(ev({ id: `quake:${e.id}`, category: 'hazard', severity: s, title: `Earthquake ${p.title}`, detail: `${Math.round(d / 1000)} km from Brisbane, depth ${p.depth_km ?? '?'} km`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'Geoscience Australia' }, parseT(p.time)));
    } else if (e.kind === 'dam') {
      if (!p.spilling && (Number(p.percent_full) || 0) < 100) continue;
      const pf = Number(p.percent_full) || 0;
      out.push(ev({ id: `dam:${e.id}`, category: 'hazard', severity: pf >= 120 ? 'high' : /wivenhoe|somerset|north pine/i.test(p.dam) ? 'medium' : 'low', title: `${p.dam} Dam ${p.spilling ? 'spilling' : 'at full supply'} (${p.percent_full}%)`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'Seqwater' }));
    } else if (e.kind === 'gauge') {
      const v = Number(p.value);
      if (!Number.isFinite(v)) continue;
      if (/stream/i.test(p.sensor_type)) {
        const mi = Number(p.minor), mo = Number(p.moderate), ma = Number(p.major);
        if (!Number.isFinite(mi)) continue;
        const s: Severity | null = Number.isFinite(ma) && v >= ma ? 'critical' : Number.isFinite(mo) && v >= mo ? 'high' : v >= mi ? 'medium' : v >= mi - 0.3 ? 'low' : null;
        if (s) out.push(ev({ id: `gauge:${p.gauge}`, category: 'hazard', severity: s, title: `${p.location_name}: stream ${v} m (${s === 'low' ? 'approaching minor flood level' : p.flood_status ?? 'above flood level'})`, detail: `Minor ${mi} m · moderate ${mo} m · major ${ma} m`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'BCC telemetry' }));
      } else {
        const t = parseT(p.measured) ?? 0, prev = rainPrev.get(p.gauge);
        let burst = 0;
        if (prev && t > prev.t && t - prev.t <= 1800 && v >= prev.v) burst = v - prev.v;
        if (!prev || t > prev.t) rainPrev.set(p.gauge, { t, v });
        const s: Severity | null = v >= 100 || burst >= 30 ? 'high' : v >= 50 || burst >= 15 ? 'medium' : v >= 25 ? 'low' : null;
        if (s) out.push(ev({ id: `rain:${p.gauge}`, category: 'weather', severity: s, title: `${burst >= 15 ? 'Intense rain' : 'Heavy rain'} at ${p.location_name}: ${v} mm since 9am`, detail: burst ? `${burst} mm in the last reading interval` : undefined, lon: e.lon, lat: e.lat, entity: ent(e), source: 'BCC telemetry' }));
      }
    } else if (e.kind === 'bom') {
      const g = Number(p.gust_kmh) || 0, r = Number(p.rain_since_9am_mm) || 0, tc = Number(p.air_temp_c);
      const parts: [Severity, string][] = [];
      if (g >= 65) parts.push([g >= 90 ? 'high' : 'medium', `gusts ${g} km/h`]);
      if (r >= 50) parts.push([r >= 100 ? 'high' : 'medium', `${r} mm rain since 9am`]);
      if (tc >= 40) parts.push(['medium', `${tc} °C`]);
      if (!parts.length || !inBox(e.lon, e.lat, SEQ)) continue;
      const s = parts.reduce<Severity>((a, [x]) => (sevRank(x) > sevRank(a) ? x : a), 'info');
      out.push(ev({ id: `wx:${e.id}`, category: 'weather', severity: s, title: `${p.station}: ${parts.map((x) => x[1]).join(', ')}`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'BoM' }));
    } else if (e.kind === 'air-quality') {
      const lvl = Number(p.rating_level) || 0;
      if (lvl < 4 || !/south east/i.test(p.region ?? '')) continue;
      out.push(ev({ id: `aq:${e.id}`, category: 'environment', severity: lvl >= 6 ? 'critical' : lvl === 5 ? 'high' : 'medium', title: `Air quality ${p.rating} at ${p.station}`, lon: e.lon, lat: e.lat, entity: ent(e), source: 'DESI air monitoring' }));
    } else if (e.kind === 'ed') {
      if (!inBox(e.lon, e.lat, SEQ)) continue;
      const w = Number(p.waiting) || 0, m = Number(p.median_wait_min) || 0, id = e.id;
      const avg = emaWait.get(id);
      emaWait.set(id, avg === undefined ? w : avg * 0.9 + w * 0.1);
      const spike = avg !== undefined && w >= 25 && w >= 1.6 * avg;
      const s: Severity | null = m >= 150 ? 'high' : m >= 90 || w >= 50 || spike ? 'medium' : p.alert ? 'low' : null;
      if (s) out.push(ev({ id: `ed:${id}`, category: 'health', severity: s, title: `${p.facility} ED: ${w} waiting, median ${m} min${spike ? ' (spike)' : ''}`, detail: p.alert ? String(p.alert).replace(/<[^>]+>/g, ' ').slice(0, 200) : undefined, lon: e.lon, lat: e.lat, entity: ent(e), source: 'Queensland Health' }));
    }
  }
  for (const [k, list] of cells) {
    const [lon, lat] = [list.reduce((s, e) => s + e.lon, 0) / list.length, list.reduce((s, e) => s + e.lat, 0) / list.length];
    out.push(ev({ id: `hotspots:${k}`, category: 'hazard', severity: list.length >= 5 && inBox(lon, lat, BRISBANE) ? 'medium' : 'low', title: `${list.length} satellite fire hotspot${list.length > 1 ? 's' : ''} detected`, detail: `Within ~10 km cell; max confidence ${Math.max(...list.map((e) => Number(e.props.confidence_pct) || 0))}%`, lon, lat, entity: ent(list[0]), source: 'DEA Hotspots' }, parseT(list[0].props.observed)));
  }
}

function weatherWarnings(out: Draft[]) {
  for (const w of L.warnings) {
    if (w.kind !== 'bom') continue;
    const t = w.title, seq = !!w.props.south_east;
    let s: Severity = /very dangerous|destructive|cyclone/i.test(t) ? 'critical' : /severe thunderstorm|severe weather|major flood/i.test(t) ? 'high' : /moderate flood|fire weather|heatwave|wind/i.test(t) ? 'medium' : 'low';
    if (/final|cancel/i.test(t)) s = 'info';
    if (!seq) s = 'info';
    out.push(ev({ id: `bom:${w.id}`, category: 'weather', severity: s, title: t, detail: seq ? 'Affects South East Queensland' : 'Queensland (outside SEQ)', entity: { type: 'warning', id: w.id, title: t, subtitle: `BoM ${w.props.warning_type ?? 'warning'}` }, source: 'Bureau of Meteorology' }, w.start));
  }
}

function crimeEvents(out: Draft[]) {
  for (const d of G.divisions) {
    const ch = Number(d.props.change_pct), tot = Number(d.props.total_offences_12m) || 0;
    if (!(ch >= 20) || tot < 500 || !inBox(d.c[0], d.c[1], BRISBANE)) continue;
    out.push(ev({ id: `crime-div:${d.id}`, category: 'crime', severity: ch >= 40 ? 'medium' : 'low', title: `${d.name} division: offences up ${ch}% year-on-year`, detail: `${tot.toLocaleString('en-AU')} offences in the 12 months to ${d.props.period_to ?? '?'} (previous ${d.props.previous_12m ?? '?'})`, lon: d.c[0], lat: d.c[1], entity: divisionRef(d), source: 'Queensland Police Service' }));
  }
}

// System events from source health transitions.
const sysQueue: Draft[] = [];
const openDown = new Map<string, string>(); // source name -> id of its current "down" event (ended on recovery)
const sysPush = (name: string, down: boolean, d: Draft) => {
  if (down) openDown.set(name, d.id);
  else openDown.delete(name);
  sysQueue.push(d);
};
onHealth((name: string, h: Health, prev?: Health) => {
  if (!prev && h.ok) return; // first success: not news
  const label = name.replace(/^feed:/, '').replace(/[-:]/g, ' ');
  if (!h.ok) sysPush(name, true, ev({ id: `system:${name}:${Math.floor(h.since / 1000)}`, category: 'system', severity: /transit|vehicles/.test(name) ? 'high' : 'medium', title: `Feed unavailable: ${label}`, detail: h.error, source: 'fusion' }));
  else sysPush(name, false, ev({ id: `system:${name}:${Math.floor(h.since / 1000)}`, category: 'system', severity: 'info', title: `Feed recovered: ${label}`, detail: prev?.since ? `Down for ${Math.round((h.since - prev.since) / 60000)} min` : undefined, source: 'fusion' }));
});
let transitDown = false;
function transitHealth(out: Draft[]) {
  const stale = transitState.lastOk ? Date.now() - transitState.lastOk > 3 * 60_000 : false;
  if (stale !== transitDown) {
    transitDown = stale;
    sysPush('translink-vehicles', stale, ev({ id: `system:translink-vehicles:${now()}`, category: 'system', severity: stale ? 'high' : 'info', title: stale ? 'TransLink realtime feed stale (> 3 min)' : 'TransLink realtime feed recovered', detail: transitState.lastError || undefined, source: 'fusion' }));
  }
  out.push(...sysQueue.splice(0));
}

// Merge the freshly derived drafts into the log.
export function derive() {
  const drafts: Draft[] = [];
  for (const fn of [trafficEvents, transitEvents, aviationEvents, utilityEvents, hazardEvents, weatherWarnings, crimeEvents, transitHealth]) {
    try { fn(drafts); } catch (err) { console.error('[fusion] event derivation failed', fn.name, err); }
  }
  const t = now(), seen = new Set<string>();
  firstDerive ||= t;
  for (const { start, ...d } of drafts) {
    if (seen.has(d.id)) continue;
    seen.add(d.id);
    const cur = log.get(d.id);
    if (cur) {
      const changed = cur.severity !== d.severity || cur.title !== d.title;
      Object.assign(cur, d, { time: cur.time, active: true, ended: undefined, updated: changed ? t : d.updated ?? cur.updated ?? t });
    } else {
      // time = source start when it lies within the log window, else first-seen
      const time = start && start <= t + 300 && t - start < KEEP_S ? start : t;
      if (time === t && t - firstDerive < 120) baseline.add(d.id);
      log.set(d.id, { ...d, time, updated: d.updated ?? t, active: true });
    }
  }
  const sysIds = new Set<string>();
  for (const [id, e] of log) {
    if (e.category === 'system') {
      // "down" notices stay active until the source recovers; recovery notices are active for 10 min
      sysIds.add(id);
      const active = e.severity === 'info' ? t - e.time < 600 : [...openDown.values()].includes(id);
      if (e.active && !active) e.ended = t;
      e.active = active;
    }
    else if (!seen.has(id) && e.active) { e.active = false; e.ended = t; }
    if (!e.active && t - (e.ended ?? e.updated ?? e.time) > KEEP_S) (log.delete(id), baseline.delete(id));
  }
  if (log.size > LOG_MAX) {
    const old = [...log.values()].filter((e) => !e.active).sort((a, b) => (a.ended ?? a.time) - (b.ended ?? b.time));
    for (const e of old.slice(0, log.size - LOG_MAX)) (log.delete(e.id), baseline.delete(e.id));
  }
  lastDerive = Date.now();
}

export interface EventQuery { since?: number; limit?: number; category?: string[]; minSeverity?: Severity; active?: boolean; sort?: 'rank' | 'time'; bbox?: BBox; poly?: import('./geo.ts').MultiPoly; near?: { lon: number; lat: number; m: number }; entity?: { type: string; id: string } }
export function queryEvents(q: EventQuery = {}): FEvent[] {
  const minR = q.minSeverity ? sevRank(q.minSeverity) : 0;
  const out: FEvent[] = [];
  for (const e of log.values()) {
    if (q.since !== undefined && (e.updated ?? e.time) < q.since && e.time < q.since) continue;
    if (q.category && !q.category.includes(e.category)) continue;
    if (sevRank(e.severity) < minR) continue;
    if (q.active !== undefined && !!e.active !== q.active) continue;
    if (q.entity && !(e.entity?.type === q.entity.type && e.entity.id === q.entity.id)) {
      if (!q.near) continue;
    }
    if (q.bbox && (e.lon === undefined || !inBox(e.lon, e.lat!, q.bbox))) continue;
    if (q.poly && (e.lon === undefined || !inMulti(e.lon, e.lat!, q.poly))) continue;
    if (q.near) {
      const isEnt = q.entity && e.entity?.type === q.entity.type && e.entity.id === q.entity.id;
      if (!isEnt && (e.lon === undefined || dist(q.near.lon, q.near.lat, e.lon, e.lat!) > q.near.m)) continue;
    }
    out.push(e);
  }
  if (q.sort === 'time') out.sort((a, b) => b.time - a.time);
  else out.sort((a, b) => Number(!!b.active) - Number(!!a.active) || sevRank(b.severity) - sevRank(a.severity) || b.time - a.time);
  return q.limit ? out.slice(0, q.limit) : out;
}
export const logSize = () => log.size;
export const eventsFirstSeenSince = (t: number) => { let n = 0; for (const e of log.values()) if (e.time >= t && e.category !== 'system' && e.category !== 'crime' && !baseline.has(e.id)) n++; return n; };
