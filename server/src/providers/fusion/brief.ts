// Situation report: headline, overall status, rolling metrics (sampled every minute) and per-domain sections.
import type { Severity, SitRep } from '../../../../shared/types.ts';
import { inBox } from './geo.ts';
import { G, divisionRef, routeRef } from './gazetteer.ts';
import { type FEvent, eventsFirstSeenSince, queryEvents, sevRank } from './events.ts';
import { BRISBANE, L, SEQ, liveRef, transitState } from './live.ts';

type Section = SitRep['sections'][number];
const N = 60; // samples kept (1 per minute → 1 h of trend)
const series = new Map<string, number[]>();
export const routeSeries = new Map<string, number[]>(); // routeId → on-time % samples
const push = (m: Map<string, number[]>, k: string, v: number) => {
  const a = m.get(k) ?? [];
  a.push(v);
  if (a.length > N) a.shift();
  m.set(k, a);
};

export function networkStats() {
  let n = 0, onTime = 0, sum = 0;
  const routes = new Map<string, { n: number; onTime: number; sum: number; bris: number }>();
  for (const f of transitState.vehicles) {
    const d = f.properties.delaySeconds;
    if (typeof d !== 'number' || Math.abs(d) > 3 * 3600) continue;
    n++; sum += d;
    if (Math.abs(d) <= 180) onTime++;
    const id = f.properties.routeId;
    if (!id) continue;
    const r = routes.get(id) ?? { n: 0, onTime: 0, sum: 0, bris: 0 };
    r.n++; r.sum += d;
    if (inBox(f.geometry.coordinates[0], f.geometry.coordinates[1], BRISBANE)) r.bris++;
    if (Math.abs(d) <= 180) r.onTime++;
    routes.set(id, r);
  }
  return { vehicles: transitState.vehicles.length, n, onTimePct: n ? (100 * onTime) / n : null, avgDelay: n ? sum / n : null, routes };
}

const incidentsNow = () => L.ents.filter((e) => e.type === 'incident' && ['crash', 'hazard', 'flooding', 'congestion'].includes(e.kind) && inBox(e.lon, e.lat, BRISBANE));
const unplanned = () => L.ents.filter((e) => e.kind === 'outage' && inBox(e.lon, e.lat, SEQ));
const customersOut = () => unplanned().reduce((s, e) => s + (Number(e.props.customers_affected) || 0), 0);

export function sample() {
  const ns = networkStats();
  push(series, 'vehicles', ns.vehicles);
  if (ns.onTimePct !== null) push(series, 'ontime', Math.round(ns.onTimePct * 10) / 10);
  push(series, 'incidents', incidentsNow().length);
  push(series, 'aircraft', L.ents.filter((e) => e.type === 'aircraft' && !e.props.onGround).length);
  push(series, 'outages', customersOut());
  push(series, 'eph', eventsFirstSeenSince(Math.floor(Date.now() / 1000) - 3600));
  for (const [id, r] of ns.routes) if (r.n >= 2) push(routeSeries, id, Math.round((100 * r.onTime) / r.n));
  // drop routes with no recent samples (keep memory bounded)
  if (routeSeries.size > 800) for (const k of [...routeSeries.keys()].slice(0, routeSeries.size - 800)) routeSeries.delete(k);
}

const maxSev = (evs: FEvent[], floor: Severity = 'info'): Severity => evs.reduce<Severity>((a, e) => (sevRank(e.severity) > sevRank(a) ? e.severity : a), floor);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const trend = (k: string) => (series.get(k) ?? []).slice(-30);

export function buildBrief(): SitRep {
  const ns = networkStats();
  const active = queryEvents({ active: true }).filter((e) => e.category !== 'system' || e.severity !== 'info');
  const by = (c: string) => active.filter((e) => e.category === c);
  const inc = incidentsNow(), crashes = inc.filter((e) => e.kind === 'crash');
  const outs = unplanned(), cust = customersOut();
  const major = outs.filter((e) => (Number(e.props.customers_affected) || 0) >= 1000);
  const seqWarn = L.warnings.filter((w) => w.kind === 'bom' && w.props.south_east && !/final|cancel/i.test(w.title));
  const onTime = ns.onTimePct;

  // ---- headline
  const parts: string[] = [];
  if (onTime !== null) parts.push(`Network ${Math.round(onTime)}% on-time`);
  parts.push(plural(crashes.length, 'crash').replace('crashs', 'crashes'));
  if (major.length) parts.push(plural(major.length, 'major outage'));
  else if (outs.length) parts.push(`${plural(outs.length, 'outage')} (${cust.toLocaleString('en-AU')} customers)`);
  const sw = seqWarn.find((w) => /severe|dangerous|destructive|cyclone/i.test(w.title)) ?? seqWarn[0];
  if (sw) parts.push(/severe/i.test(sw.title) ? 'Severe weather warning for SEQ' : sw.title.replace(/ for .*$/, ' for SEQ'));
  const fireW = by('hazard').filter((e) => e.id.startsWith('fire:') && sevRank(e.severity) >= 2);
  if (fireW.length) parts.push(plural(fireW.length, 'bushfire warning'));
  const avEm = by('aviation').filter((e) => e.id.startsWith('aviation-emergency'));
  if (avEm.length) parts.push(plural(avEm.length, 'aircraft emergency').replace('emergencys', 'emergencies'));
  const headline = parts.join(' · ');

  const status = maxSev(active);

  // ---- metrics
  const sevOnTime: Severity = onTime === null ? 'info' : onTime < 45 ? 'high' : onTime < 60 ? 'medium' : onTime < 75 ? 'low' : 'info';
  const metrics: SitRep['metrics'] = [
    { label: 'Vehicles tracked', value: ns.vehicles, trend: trend('vehicles'), severity: ns.vehicles === 0 ? 'high' : 'info' },
    { label: 'On-time', value: onTime === null ? '–' : Math.round(onTime * 10) / 10, unit: '%', trend: trend('ontime'), severity: sevOnTime },
    { label: 'Active incidents', value: inc.length, trend: trend('incidents'), severity: crashes.length >= 5 ? 'medium' : 'info' },
    { label: 'Aircraft', value: L.ents.filter((e) => e.type === 'aircraft' && !e.props.onGround).length, trend: trend('aircraft'), severity: avEm.length ? 'high' : 'info' },
    { label: 'Customers without power', value: cust, trend: trend('outages'), severity: cust >= 5000 ? 'critical' : cust >= 1000 ? 'high' : cust >= 200 ? 'medium' : 'info' },
    { label: 'Events / hour', value: eventsFirstSeenSince(Math.floor(Date.now() / 1000) - 3600), trend: trend('eph') },
  ];

  // ---- sections
  const sections: Section[] = [];
  const item = (e: FEvent) => ({ text: e.title, entity: e.entity, severity: e.severity });
  {
    const worst = [...ns.routes].filter(([, r]) => r.n >= 3 && r.bris * 2 >= r.n).sort((a, b) => b[1].sum / b[1].n - a[1].sum / a[1].n).slice(0, 3);
    const alerts = L.warnings.filter((w) => w.kind === 'transit' && w.active);
    const items: Section['items'] = [
      { text: onTime === null ? 'No realtime delay data' : `${Math.round(onTime)}% of ${ns.n} vehicles within ±3 min; average delay ${Math.round((ns.avgDelay ?? 0) / 60)} min`, severity: sevOnTime },
      ...worst.map(([id, r]) => {
        const route = G.routeById.get(id);
        return { text: `${route ? `${route.shortName} ${route.longName}` : id}: avg ${Math.round(r.sum / r.n / 60)} min late (${r.n} vehicles)`, entity: route ? routeRef(route) : undefined, severity: (r.sum / r.n > 900 ? 'medium' : 'low') as Severity };
      }),
      { text: `${plural(alerts.length, 'active service alert')}`, severity: alerts.some((a) => a.props.effect === 'NO_SERVICE') ? 'high' : alerts.length ? 'low' : 'info' },
      ...by('transit').filter((e) => e.id.startsWith('transit-alert') || e.id.startsWith('transit-cancel')).slice(0, 3).map(item),
    ];
    sections.push({ title: 'Transport', severity: maxSev(by('transit')), items });
  }
  {
    const ev = by('traffic');
    const items: Section['items'] = [
      { text: `${plural(crashes.length, 'crash').replace('crashs', 'crashes')}, ${plural(inc.filter((e) => e.kind === 'hazard').length, 'hazard')}, ${inc.filter((e) => e.kind === 'flooding').length} flooded roads in Brisbane`, severity: crashes.length >= 5 ? 'medium' : 'info' },
      ...ev.filter((e) => sevRank(e.severity) >= 1).slice(0, 5).map(item),
    ];
    sections.push({ title: 'Traffic', severity: maxSev(ev), items });
  }
  {
    const ev = [...by('hazard'), ...by('weather'), ...by('environment')].sort((a, b) => sevRank(b.severity) - sevRank(a.severity));
    const obs = L.ents.find((e) => e.id === 'bom-94576');
    const items: Section['items'] = [];
    if (obs) items.push({ text: `Brisbane: ${obs.props.air_temp_c ?? '?'} °C, ${obs.props.wind_dir ?? ''} ${obs.props.wind_kmh ?? '?'} km/h, ${obs.props.rain_since_9am_mm ?? 0} mm since 9am`, entity: liveRef(obs) });
    items.push({ text: seqWarn.length ? `${plural(seqWarn.length, 'BoM warning')} for SEQ` : 'No BoM warnings for SEQ', severity: seqWarn.length ? maxSev(by('weather').filter((e) => e.id.startsWith('bom:'))) : 'info' });
    items.push(...ev.filter((e) => sevRank(e.severity) >= 1).slice(0, 6).map(item));
    sections.push({ title: 'Hazards & Weather', severity: maxSev(ev), items });
  }
  {
    const ev = by('utilities');
    const items: Section['items'] = [
      { text: outs.length ? `${plural(outs.length, 'unplanned outage')} · ${cust.toLocaleString('en-AU')} customers affected` : 'No unplanned power outages', severity: metrics[4].severity },
      ...ev.filter((e) => sevRank(e.severity) >= 1).slice(0, 4).map(item),
    ];
    sections.push({ title: 'Utilities', severity: maxSev(ev), items });
  }
  {
    const eds = L.ents.filter((e) => e.kind === 'ed' && inBox(e.lon, e.lat, BRISBANE)).sort((a, b) => (Number(b.props.waiting) || 0) - (Number(a.props.waiting) || 0));
    const ev = by('health');
    const items: Section['items'] = [
      ...eds.slice(0, 3).map((e) => ({ text: `${e.props.facility}: ${e.props.waiting ?? '?'} waiting, median ${e.props.median_wait_min ?? '?'} min`, entity: liveRef(e), severity: ((Number(e.props.median_wait_min) || 0) >= 90 ? 'medium' : 'info') as Severity })),
      ...ev.filter((e) => sevRank(e.severity) >= 2).slice(0, 3).map(item),
    ];
    if (!items.length) items.push({ text: 'Emergency department data unavailable' });
    sections.push({ title: 'Health', severity: maxSev(ev), items });
  }
  {
    const divs = G.divisions.filter((d) => d.props.region === 'Brisbane' || inBox(d.c[0], d.c[1], BRISBANE)).filter((d) => Number.isFinite(Number(d.props.change_pct)) && (Number(d.props.total_offences_12m) || 0) >= 300);
    divs.sort((a, b) => Number(b.props.change_pct) - Number(a.props.change_pct));
    const total = divs.reduce((s, d) => s + (Number(d.props.total_offences_12m) || 0), 0);
    const items: Section['items'] = divs.slice(0, 4).map((d) => ({
      text: `${d.name}: ${Number(d.props.total_offences_12m).toLocaleString('en-AU')} offences (${d.props.change_pct > 0 ? '+' : ''}${d.props.change_pct}% on previous 12 months)`,
      entity: divisionRef(d), severity: (Number(d.props.change_pct) >= 40 ? 'medium' : Number(d.props.change_pct) >= 20 ? 'low' : 'info') as Severity,
    }));
    if (total) items.unshift({ text: `${total.toLocaleString('en-AU')} offences recorded across ${divs.length} Greater Brisbane divisions (12 months to ${divs[0]?.props.period_to ?? '?'})` });
    if (!items.length) items.push({ text: 'QPS crime data loading…' });
    sections.push({ title: 'Public Safety', severity: maxSev(by('crime'), 'info'), items });
  }

  return { generated: Math.floor(Date.now() / 1000), headline, status, metrics, sections, topEvents: active.filter((e) => e.category !== 'system').slice(0, 12) };
}
