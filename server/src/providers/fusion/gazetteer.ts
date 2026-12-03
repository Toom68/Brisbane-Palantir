// Static reference data ("the gazetteer"): suburbs, SA2 statistics, crime areas, stops, routes, key assets, Wikidata
// places and the layer catalog. Loaded once in the background (from other providers' cached routes) and refreshed
// every few hours. Kept compact: only names/centroids/polygons and the handful of stats the dossiers show.
import type { EntityRef } from '../../../../shared/types.ts';
import { type BBox, Grid, type LonLat, type MultiPoly, areaKm2, bboxOf, centroid, inBox, inMulti, repPoint, toMulti } from './geo.ts';
import { featuresOnce, fetchOnce } from './sources.ts';

export const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/,/g, '')) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

export interface Suburb {
  id: string; name: string; code: string; poly: MultiPoly; bbox: BBox; c: LonLat; areaKm2: number;
  bcc: boolean; urp?: number; irsad?: number; irsd?: number; sa2?: string; division?: string;
}
export interface SA2 {
  code: string; name: string; poly: MultiPoly; bbox: BBox; c: LonLat; sa3?: string; lga?: string;
  pop?: number; popYear?: number; density?: number; growthPct?: number; medianAge?: number; medianIncome?: number; hhIncomeWeekly?: number;
  crime?: Record<string, any>;
}
export interface Division { id: string; name: string; poly: MultiPoly; bbox: BBox; c: LonLat; props: Record<string, any> }
export interface Stop { id: string; name: string; code?: string; lon: number; lat: number; mode: string; modes: string[]; routes: string[]; station: boolean; zone?: string }
export interface Route { routeId: string; shortName: string; longName: string; mode: string; color?: string; url?: string }
export type AssetKind = 'school' | 'police' | 'fire' | 'ambulance' | 'ses' | 'rescue' | 'hospital';
export interface Asset { kind: AssetKind; key: string; name: string; lon: number; lat: number; layerId: string; detail?: string }
export interface WikiPlace { id: string; name: string; description?: string; type?: string; lon: number; lat: number; heritage?: boolean }
export interface LayerIdx { id: string; title: string; source: string; theme: string; kind: string; geometry: string; featureCount?: number; dataUrl?: string; minZoom?: number; description?: string }

export const G = {
  suburbs: [] as Suburb[],
  suburbById: new Map<string, Suburb>(),
  sa2: new Map<string, SA2>(),
  divisions: [] as Division[],
  stops: [] as Stop[],
  stopById: new Map<string, Stop>(),
  stopGrid: new Grid<Stop>(),
  routes: [] as Route[],
  routeById: new Map<string, Route>(),
  routeByShort: new Map<string, Route>(),
  assets: [] as Asset[],
  assetGrid: new Grid<Asset>(),
  wiki: [] as WikiPlace[],
  wikiGrid: new Grid<WikiPlace>(),
  layers: [] as LayerIdx[],
  layerById: new Map<string, LayerIdx>(),
  loaded: new Set<string>(),
  version: 0, // bumped on each (re)load: search index rebuilds lazily
};


// Display name for ABS SAL names: drop the "(Qld)" / "(Brisbane - Qld)" disambiguators unless needed for uniqueness.
function cleanNames(raw: string[]): string[] {
  const base = raw.map((n) => n.replace(/\s*\(([^)]*)\)\s*$/, '').trim());
  const counts = new Map<string, number>();
  for (const b of base) counts.set(b, (counts.get(b) ?? 0) + 1);
  return raw.map((n, i) => (counts.get(base[i])! > 1 ? n.replace(/\s*-?\s*Qld\)/, ')').replace(/\(\)/, '').trim() : base[i]));
}

async function loadSuburbs() {
  const [sal, seifa, bcc] = await Promise.all([
    featuresOnce('gazetteer:suburbs', '/api/qld/geo/abs-asgs2021-sal', 120000),
    featuresOnce('gazetteer:seifa', '/api/qld/geo/abs-seifa2021-sal', 120000),
    featuresOnce('gazetteer:bcc-suburbs', '/api/bcc/geo/suburb-boundaries', 120000),
  ]);
  if (!sal.length) return false;
  const bccNames = new Set(bcc.map((f) => String(f.properties.suburb_name ?? '').toLowerCase()));
  const seifaBy = new Map(seifa.map((f) => [String(f.properties.sal_code_2021), f.properties]));
  const names = cleanNames(sal.map((f) => String(f.properties.sal_name_2021 ?? '')));
  const out: Suburb[] = [];
  sal.forEach((f, i) => {
    const poly = toMulti(f.geometry), bbox = poly && bboxOf(poly), c = poly && centroid(poly);
    if (!poly || !bbox || !c || !names[i]) return;
    const code = String(f.properties.sal_code_2021);
    const s = seifaBy.get(code);
    out.push({
      id: slug(names[i]), name: names[i], code, poly, bbox, c, areaKm2: num(f.properties.area_albers_sqkm) ?? areaKm2(poly),
      bcc: bccNames.has(names[i].toLowerCase()), urp: num(s?.urp), irsad: num(s?.irsad_aus_decile), irsd: num(s?.irsd_aus_decile),
    });
  });
  G.suburbs = out;
  G.suburbById = new Map(out.map((s) => [s.id, s]));
  return true;
}

async function loadSa2() {
  const [geo, pop, crime] = await Promise.all([
    featuresOnce('gazetteer:sa2-population', '/api/qld/geo/abs-regional-population-2025-sa2', 120000),
    featuresOnce('gazetteer:sa2-people', '/api/qld/geo/abs-dbr-population-people-sa2', 120000),
    featuresOnce('gazetteer:qps-sa2', '/api/intel/geo/qps-crime-sa2', 180000),
  ]);
  const m = new Map<string, SA2>();
  const ensure = (f: any): SA2 | undefined => {
    const code = String(f.properties.sa2_code_2021 ?? f.properties.sa2_code ?? '');
    if (!code) return undefined;
    let s = m.get(code);
    if (!s) {
      const poly = toMulti(f.geometry), bbox = poly && bboxOf(poly), c = poly && centroid(poly);
      if (!poly || !bbox || !c) return undefined;
      s = { code, name: String(f.properties.sa2_name_2021 ?? f.properties.sa2_name ?? code), poly, bbox, c };
      m.set(code, s);
    }
    return s;
  };
  for (const f of geo) {
    const s = ensure(f);
    if (!s) continue;
    const p = f.properties;
    s.sa3 = p.sa3_name_2021;
    for (const y of [2025, 2024, 2023]) if (num(p[`erp_${y}`]) !== undefined) { s.pop = num(p[`erp_${y}`]); s.popYear = y; break; }
    s.density = num(p.pop_density_2025_people_per_km2);
    s.growthPct = num(p.erp_change_per_cent_2024_25);
  }
  for (const f of pop) {
    const s = m.get(String(f.properties.sa2_code_2021)) ?? ensure(f);
    if (s) s.medianAge = num(f.properties.erp_232024);
  }
  for (const f of crime) {
    const s = m.get(String(f.properties.sa2_code)) ?? ensure(f);
    if (s) (s.crime = f.properties), (s.lga ??= f.properties.lga);
  }
  G.sa2 = m;
  return m.size > 0;
}

// Income is loaded separately (and last): the payload is the widest of the SA2 layers.
async function loadIncome() {
  const inc = await featuresOnce('gazetteer:sa2-income', '/api/qld/geo/abs-dbr-income-sa2', 120000);
  for (const f of inc) {
    const s = G.sa2.get(String(f.properties.sa2_code_2021));
    if (!s) continue;
    s.medianIncome = num(f.properties.income_172022);
    s.hhIncomeWeekly = num(f.properties.equiv_22021);
    s.lga ??= f.properties.lga_name_2021;
  }
  return inc.length > 0;
}

async function loadDivisions() {
  const fs = await featuresOnce('gazetteer:qps-divisions', '/api/intel/geo/qps-crime-divisions', 180000);
  const out: Division[] = [];
  for (const f of fs) {
    const poly = toMulti(f.geometry), bbox = poly && bboxOf(poly), c = poly && centroid(poly);
    const name = String(f.properties.division ?? f.id ?? '');
    if (!poly || !bbox || !c || !name) continue;
    const { title: _t, ...props } = f.properties;
    out.push({ id: slug(name), name, poly, bbox, c, props });
  }
  if (out.length) G.divisions = out;
  return out.length > 0;
}

// Point-in-polygon lookups.
export const suburbAt = (lon: number, lat: number) => G.suburbs.find((s) => inBox(lon, lat, s.bbox) && inMulti(lon, lat, s.poly));
export const sa2At = (lon: number, lat: number) => {
  for (const s of G.sa2.values()) if (inBox(lon, lat, s.bbox) && inMulti(lon, lat, s.poly)) return s;
};
export const divisionAt = (lon: number, lat: number) => G.divisions.find((d) => inBox(lon, lat, d.bbox) && inMulti(lon, lat, d.poly));
// Nearest suburb (containing, else nearest centroid within 5 km)
export function nearestSuburb(lon: number, lat: number): Suburb | undefined {
  const s = suburbAt(lon, lat);
  if (s) return s;
  let best: Suburb | undefined, bd = 0.05 ** 2;
  for (const x of G.suburbs) {
    const d = (x.c[0] - lon) ** 2 + (x.c[1] - lat) ** 2;
    if (d < bd) (bd = d), (best = x);
  }
  return best;
}

function linkSuburbStats() {
  for (const s of G.suburbs) {
    s.sa2 = sa2At(s.c[0], s.c[1])?.code;
    s.division = divisionAt(s.c[0], s.c[1])?.id;
  }
}

async function loadTransit() {
  const [stops, routes] = await Promise.all([
    featuresOnce('transit:stops', '/api/transit/stops', 60000),
    fetchOnce<any[]>('transit:routes', '/api/transit/routes', []),
  ]);
  if (Array.isArray(routes) && routes.length) {
    G.routes = routes.map((r) => ({ routeId: r.routeId, shortName: r.shortName, longName: r.longName, mode: r.mode, color: r.color, url: r.url }));
    G.routeById = new Map(G.routes.map((r) => [r.routeId, r]));
    // prefer the mode with most significance when short names collide (rail > ferry > tram > bus)
    const rank: Record<string, number> = { rail: 4, ferry: 3, tram: 2, bus: 1 };
    G.routeByShort = new Map();
    for (const r of G.routes) {
      const cur = G.routeByShort.get(r.shortName);
      if (!cur || (rank[r.mode] ?? 0) > (rank[cur.mode] ?? 0)) G.routeByShort.set(r.shortName, r);
    }
  }
  if (stops.length) {
    G.stops = stops.flatMap((f): Stop[] => {
      const p = f.properties, [lon, lat] = f.geometry?.coordinates ?? [];
      if (typeof lon !== 'number') return [];
      return [{
        id: String(p.stopId), name: String(p.name ?? p.stopId), code: p.code || undefined, lon, lat, mode: p.mode, modes: p.modes ?? [p.mode],
        routes: String(p.routes ?? '').split(',').map((x) => x.trim()).filter(Boolean), station: p.locationType === 1, zone: p.zone,
      }];
    });
    G.stopById = new Map(G.stops.map((s) => [s.id, s]));
    G.stopGrid = new Grid(G.stops);
  }
  return stops.length > 0 && routes.length > 0;
}

async function loadAssets() {
  const [schools, ems, hospitals] = await Promise.all([
    featuresOnce('gazetteer:schools', '/api/qld/geo/state-and-non-state-school-details', 120000),
    featuresOnce('gazetteer:emergency-services', '/api/qld/geo/physicalinfrastructure-emergency-services-points', 120000),
    featuresOnce('gazetteer:hospitals', '/api/qld/geo/hospital-performance', 120000),
  ]);
  const out: Asset[] = [];
  const pt = (f: any) => repPoint(f.geometry);
  for (const f of schools) {
    const p = f.properties, c = pt(f);
    if (!c || p['Centre Status'] === 'Closed') continue;
    out.push({ kind: 'school', key: String(f.id ?? p['Centre Code']), name: p['Centre Name'], lon: c[0], lat: c[1], layerId: 'qld:state-and-non-state-school-details', detail: [p['Centre Type'], p['Official Low Year Level'] && `${p['Official Low Year Level']}–${p['Official High Year Level']}`].filter(Boolean).join(' · ') });
  }
  const emsKind = (t: string): AssetKind => (/police/i.test(t) ? 'police' : /fire/i.test(t) ? 'fire' : /ambulance/i.test(t) ? 'ambulance' : /emergency services/i.test(t) ? 'ses' : 'rescue');
  for (const f of ems) {
    const p = f.properties, c = pt(f);
    if (!c) continue;
    out.push({ kind: emsKind(String(p.feature_type)), key: String(f.id ?? p.objectid), name: p.name ?? p.feature_type, lon: c[0], lat: c[1], layerId: 'qld:physicalinfrastructure-emergency-services-points', detail: p.feature_type });
  }
  for (const f of hospitals) {
    const p = f.properties, c = pt(f);
    if (!c) continue;
    out.push({ kind: 'hospital', key: String(f.id ?? p.FacilityCode), name: p.FacilityName, lon: c[0], lat: c[1], layerId: 'qld:hospital-performance', detail: p.FacilityType });
  }
  if (out.length) {
    G.assets = out;
    G.assetGrid = new Grid(out);
  }
  return out.length > 0;
}

async function loadWiki() {
  const fs = await featuresOnce('gazetteer:wikidata', '/api/intel/geo/wikidata', 180000);
  const out: WikiPlace[] = [];
  for (const f of fs) {
    const c = repPoint(f.geometry), p = f.properties;
    if (!c || !p.title || /^Q\d+$/.test(p.title)) continue;
    out.push({ id: String(f.id), name: p.title, description: p.description ?? undefined, type: p.type ?? undefined, lon: c[0], lat: c[1], heritage: !!p.heritage });
  }
  if (out.length) {
    G.wiki = out;
    G.wikiGrid = new Grid(out);
  }
  return out.length > 0;
}

export async function loadLayers() {
  const cat = await fetchOnce<any[]>('catalog', '/api/catalog', [], 120000);
  if (!cat.length) return false;
  G.layers = cat.map((l) => ({ id: l.id, title: l.title, source: l.source, theme: l.theme, kind: l.kind, geometry: l.geometry, featureCount: l.featureCount, dataUrl: l.dataUrl, minZoom: l.minZoom, description: l.description?.slice(0, 300) }));
  G.layerById = new Map(G.layers.map((l) => [l.id, l]));
  G.version++;
  return true;
}

const steps: [string, () => Promise<boolean>][] = [
  ['transit', loadTransit], ['suburbs', loadSuburbs], ['sa2', loadSa2], ['divisions', loadDivisions],
  ['assets', loadAssets], ['wikidata', loadWiki], ['income', loadIncome], ['layers', loadLayers],
];

// Sequential (gentle on memory/upstreams); each step retried on the next cycle if it failed.
export async function loadGazetteer(log: (m: string) => void, only?: Set<string>) {
  for (const [name, fn] of steps) {
    if (only && !only.has(name)) continue;
    const t0 = Date.now();
    try {
      if (await fn()) G.loaded.add(name);
      else log(`gazetteer ${name}: no data yet`);
    } catch (err) {
      log(`gazetteer ${name} failed: ${(err as Error).message}`);
    }
    if (name === 'divisions' || name === 'sa2' || name === 'suburbs') linkSuburbStats();
    G.version++;
    if (Date.now() - t0 > 5000) log(`gazetteer ${name} loaded in ${Date.now() - t0} ms`);
  }
}
export const missingSteps = () => new Set(steps.map(([n]) => n).filter((n) => !G.loaded.has(n)));

// ---- EntityRef builders for static entities
export const suburbRef = (s: Suburb): EntityRef => ({ type: 'suburb', id: s.id, title: s.name, subtitle: s.bcc ? 'Suburb · Brisbane City' : 'Suburb / locality', lon: s.c[0], lat: s.c[1], layerId: 'qld:abs-asgs2021-sal' });
const MODE_LABEL: Record<string, string> = { bus: 'Bus', rail: 'Train', ferry: 'Ferry', tram: 'Tram', other: 'Service' };
export const modeLabel = (m?: string) => MODE_LABEL[m ?? 'other'] ?? 'Service';
export const stopRef = (s: Stop): EntityRef => ({
  type: 'stop', id: s.id, title: s.name, subtitle: `${s.station ? 'Station' : `${modeLabel(s.mode)} stop`}${s.code ? ` ${s.code}` : ''}${s.routes.length ? ` · ${s.routes.slice(0, 6).join(', ')}${s.routes.length > 6 ? '…' : ''}` : ''}`,
  lon: s.lon, lat: s.lat, layerId: 'transit:stops',
});
export const routeRef = (r: Route): EntityRef => ({ type: 'route', id: r.routeId, title: `${r.shortName} ${r.longName}`.trim(), subtitle: `${modeLabel(r.mode)} route`, layerId: 'transit:network' });
const ASSET_LABEL: Record<AssetKind, string> = { school: 'School', police: 'Police', fire: 'Fire station', ambulance: 'Ambulance station', ses: 'SES facility', rescue: 'Rescue facility', hospital: 'Hospital' };
export const assetLabel = (k: AssetKind) => ASSET_LABEL[k];
export const assetRef = (a: Asset): EntityRef => ({ type: 'feature', id: `${a.layerId}|${a.key}`, title: a.name, subtitle: `${ASSET_LABEL[a.kind]}${a.detail && a.kind !== 'hospital' ? ` · ${a.detail}` : ''}`, lon: a.lon, lat: a.lat, layerId: a.layerId });
export const wikiRef = (w: WikiPlace): EntityRef => ({ type: 'place', id: `wikidata:${w.id}`, title: w.name, subtitle: w.description ?? w.type ?? 'Wikidata place', lon: w.lon, lat: w.lat, layerId: 'intel:wikidata' });
export const sa2Ref = (s: SA2): EntityRef => ({ type: 'crime-area', id: `sa2-${s.code}`, title: `${s.name} (SA2)`, subtitle: s.crime ? `${s.crime.total_offences} offences · last 90 days` : 'Statistical area', lon: s.c[0], lat: s.c[1], layerId: 'intel:qps-crime-sa2' });
export const divisionRef = (d: Division): EntityRef => ({
  type: 'crime-area', id: `div-${d.id}`, title: `${d.name} police division`,
  subtitle: d.props.total_offences_12m != null ? `${Number(d.props.total_offences_12m).toLocaleString('en-AU')} offences / 12 mo${d.props.change_pct != null ? ` (${d.props.change_pct > 0 ? '+' : ''}${d.props.change_pct}%)` : ''}` : 'Police division',
  lon: d.c[0], lat: d.c[1], layerId: 'intel:qps-crime-divisions',
});
export const layerRef = (l: LayerIdx): EntityRef => ({ type: 'feature', id: `layer:${l.id}`, title: l.title, subtitle: `Layer · ${l.source} · ${l.theme}`, layerId: l.id });
