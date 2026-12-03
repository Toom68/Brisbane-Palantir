// Shared building blocks for dossiers / place / area reports: property flattening, "near" + "located-in" links,
// and point lookups against BCC City Plan overlays (ArcGIS, no quota) and property addresses.
import type { EntityLink, EntityRef, Severity } from '../../../../shared/types.ts';
import { getItem } from '../bcc/store.ts';
import { type BBox, around, dist, inBox, inMulti } from './geo.ts';
import { type Asset, type AssetKind, G, assetRef, divisionAt, divisionRef, nearestSuburb, sa2At, sa2Ref, stopRef, suburbRef, wikiRef } from './gazetteer.ts';
import { L, type LiveEnt, liveRef, vehicleGrid, vehicleRef } from './live.ts';
import { arcgis, cached } from './sources.ts';

export type Metric = { label: string; value: string | number; unit?: string; severity?: Severity };
export type Rows = { label: string; value: string | number }[];

const LABELS: Record<string, string> = { lga: 'LGA', ed: 'ED', id: 'ID', wmo: 'WMO', icao24: 'ICAO 24-bit', kt: 'kt', ft: 'ft', fpm: 'ft/min', pct: '%', kmh: 'km/h', km: 'km', mm: 'mm', mw: 'MW', ml: 'ML', hpa: 'hPa', sqkm: 'km²', c: '°C', min: 'min' };
export const humanKey = (k: string) => {
  const words = k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_\s]+/g, ' ').trim().split(' ');
  const out = words.map((w) => LABELS[w.toLowerCase()] ?? w.toLowerCase()).join(' ');
  return out.charAt(0).toUpperCase() + out.slice(1);
};
const SKIP = /^(geo_|shape|st_area|st_length|globalid|objectid$|fid$|asgs_loci|title$|SHAPE__)/i;
// Flat, human-readable property map (drops empties, HTML, geometry-ish fields), capped.
export function flatProps(p: Record<string, unknown>, max = 40): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p ?? {})) {
    if (v === null || v === undefined || v === '' || SKIP.test(k) || typeof v === 'object') continue;
    let val: unknown = v;
    if (typeof v === 'string') {
      val = v.includes('<') ? v.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : v;
      if (!val) continue;
      if ((val as string).length > 500) val = (val as string).slice(0, 500) + '…';
    }
    out[humanKey(k)] = val;
    if (Object.keys(out).length >= max) break;
  }
  return out;
}

export const fmtN = (n?: number | null, d = 0) => (n == null || !Number.isFinite(n) ? '–' : n.toLocaleString('en-AU', { maximumFractionDigits: d }));

// "located-in": suburb, SA2 crime area, police division.
export function locatedIn(lon: number, lat: number): EntityLink[] {
  const links: EntityLink[] = [];
  const s = nearestSuburb(lon, lat);
  if (s) links.push({ rel: inMulti(lon, lat, s.poly) ? 'located-in' : 'near-suburb', entity: suburbRef(s) });
  const sa = sa2At(lon, lat);
  if (sa?.crime) links.push({ rel: 'crime-area', entity: sa2Ref(sa) });
  const d = divisionAt(lon, lat);
  if (d) links.push({ rel: 'policed-by', entity: divisionRef(d) });
  return links;
}

export interface NearSpec { vehicles?: number; stops?: number; cameras?: number; incidents?: number; outages?: number; fires?: number; assets?: number; wiki?: number; stations?: number; limit?: number }
const liveKinds: Record<string, (e: LiveEnt) => boolean> = {
  cameras: (e) => e.type === 'camera',
  incidents: (e) => e.type === 'incident',
  outages: (e) => e.type === 'outage',
  fires: (e) => e.type === 'fire',
  stations: (e) => e.type === 'weather-station' || e.kind === 'ed' || e.kind === 'dam',
};
// Nearby entities as 'near' links (distance-tagged, nearest first, `limit` per category).
export function nearLinks(lon: number, lat: number, spec: NearSpec, exclude?: string): EntityLink[] {
  const lim = spec.limit ?? 5;
  const out: EntityLink[] = [];
  const rel = (k: string) => (k === 'cameras' ? 'observed-by' : k === 'stops' ? 'near-stop' : 'near');
  if (spec.stops) for (const { item, d } of G.stopGrid.near(lon, lat, spec.stops, lim)) if (item.id !== exclude) out.push({ rel: rel('stops'), entity: stopRef(item), distanceM: Math.round(d) });
  if (spec.vehicles) for (const { item, d } of vehicleGrid().near(lon, lat, spec.vehicles, lim)) if (item.f.properties.id !== exclude) out.push({ rel: 'near', entity: vehicleRef(item.f), distanceM: Math.round(d) });
  for (const k of Object.keys(liveKinds) as (keyof typeof liveKinds)[]) {
    const m = spec[k as keyof NearSpec];
    if (!m) continue;
    const hits: { e: LiveEnt; d: number }[] = [];
    // outages are polygons: inside counts as distance 0
    L.grid.inBox(around(lon, lat, m + (k === 'outages' ? 3000 : 0)), (e) => {
      if (!liveKinds[k](e) || e.id === exclude) return;
      const d = e.geom && e.bbox && inBox(lon, lat, e.bbox) && /Polygon/.test(e.geom.type) && polyHas(e, lon, lat) ? 0 : dist(lon, lat, e.lon, e.lat);
      if (d <= m) hits.push({ e, d });
    });
    hits.sort((a, b) => a.d - b.d);
    for (const { e, d } of hits.slice(0, lim)) out.push({ rel: d === 0 && k === 'outages' ? 'affected-by' : rel(k), entity: liveRef(e), distanceM: Math.round(d) });
  }
  if (spec.assets) for (const { item, d } of G.assetGrid.near(lon, lat, spec.assets, lim * 2).slice(0, lim)) out.push({ rel: 'near', entity: assetRef(item), distanceM: Math.round(d) });
  if (spec.wiki) for (const { item, d } of G.wikiGrid.near(lon, lat, spec.wiki, lim)) out.push({ rel: 'near', entity: wikiRef(item), distanceM: Math.round(d) });
  return out;
}
const polyHas = (e: LiveEnt, lon: number, lat: number) => {
  const g = e.geom!;
  const m = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : null;
  return !!m && inMulti(lon, lat, m);
};

export function assetCounts(test: (lon: number, lat: number) => boolean, box: BBox): Record<AssetKind, number> & { list: Asset[] } {
  const c: any = { school: 0, police: 0, fire: 0, ambulance: 0, ses: 0, rescue: 0, hospital: 0, list: [] as Asset[] };
  G.assetGrid.inBox(box, (a) => {
    if (test(a.lon, a.lat)) (c[a.kind]++, c.list.push(a));
  });
  return c;
}

// ---- BCC City Plan overlays at a point (ArcGIS FeatureServer point-intersect queries, cached 30 min)
const OVERLAYS: { key: string; label: string; fields: string[] }[] = [
  { key: 'cp14-zoning-overlay', label: 'Zoning', fields: ['lvl2_zone', 'lvl1_zone', 'zone_code', 'zone_prec_desc'] },
  { key: 'cp14-flood-overlay-brisbane-river-flood-planning-area', label: 'Flood — Brisbane River', fields: ['ovl2_desc', 'description', 'cat_desc'] },
  { key: 'cp14-flood-overlay-creek-waterway-flood-planning-area', label: 'Flood — Creek/waterway', fields: ['ovl2_desc', 'description', 'cat_desc'] },
  { key: 'cp14-flood-overlay-overland-flow', label: 'Flood — Overland flow', fields: ['ovl2_desc', 'description', 'cat_desc'] },
  { key: 'cp14-bushfire-overlay', label: 'Bushfire', fields: ['ovl2_desc', 'description', 'cat_desc'] },
  { key: 'cp14-heritage-overlay-local-heritage-area', label: 'Heritage (local)', fields: ['ovl2_desc', 'description', 'cat_desc'] },
];
export const hubUrl = (key: string) => hubOf(key);
const hubOf = (key: string) => {
  const src = getItem(key)?.src as any;
  const h = src?.hub ?? (src?.t === 'hub' ? src : undefined);
  return h ? `${h.url}/${h.layer}` : undefined;
};
const withTimeout = <T>(p: Promise<T>, ms: number, d: T) => Promise.race([p.catch(() => d), new Promise<T>((r) => setTimeout(() => r(d), ms).unref())]);

// ArcGIS attribute names are upper-case (ODS twins are lower-case): look fields up case-insensitively.
const attr = (a: Record<string, unknown> | undefined, k: string) => {
  if (!a) return undefined;
  const hit = Object.keys(a).find((x) => x.toLowerCase() === k);
  return hit ? a[hit] : undefined;
};
export async function overlaysAt(lon: number, lat: number): Promise<{ label: string; layerId: string; value: string | null; error?: boolean }[]> {
  const pt = `${lon.toFixed(6)},${lat.toFixed(6)}`;
  const q = (url: string, extra: Record<string, string | number> = {}) =>
    withTimeout(arcgis(url, { geometry: pt, geometryType: 'esriGeometryPoint', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', outFields: '*', returnGeometry: 'false', resultRecordCount: 5, f: 'json', ...extra }), 8000, null as any);
  return Promise.all(OVERLAYS.map(async (o) => {
    const url = hubOf(o.key);
    const layerId = `bcc:${o.key}`;
    if (!url) return { label: o.label, layerId, value: null, error: true };
    let j = await q(url), note = '';
    // roads are unzoned in City Plan: report the zone of the adjacent land
    if (j && !j.features?.length && o.label === 'Zoning') (j = await q(url, { distance: 30, units: 'esriSRUnit_Meter' })), (note = ' (adjacent — point is in road reserve)');
    if (!j) return { label: o.label, layerId, value: null, error: true };
    const vals = [...new Set((j.features ?? []).map((f: any) => o.fields.map((k) => attr(f.attributes, k)).find((v) => v != null && v !== '')).filter(Boolean))] as string[];
    return { label: o.label, layerId, value: vals.length ? vals.join('; ') + note : null };
  }));
}

// Count of overlay polygons intersecting a polygon (suburb dossiers: flood/bushfire exposure).
export async function overlayCounts(rings: number[][][]): Promise<{ label: string; layerId: string; count: number | null }[]> {
  const geometry = JSON.stringify({ rings, spatialReference: { wkid: 4326 } });
  return Promise.all(OVERLAYS.slice(1, 5).map(async (o) => {
    const url = hubOf(o.key);
    if (!url) return { label: o.label, layerId: `bcc:${o.key}`, count: null };
    const j = await withTimeout(arcgis(url, { geometry, geometryType: 'esriGeometryPolygon', inSR: 4326, spatialRel: 'esriSpatialRelIntersects', returnCountOnly: 'true', f: 'json' }), 8000, null as any);
    return { label: o.label, layerId: `bcc:${o.key}`, count: j ? Number(j.count ?? 0) : null };
  }));
}

// Nearest BCC property address (ODS remote-geo, served via the bcc route's snapped-bbox cache).
export async function nearestAddress(lon: number, lat: number): Promise<{ address: string; distanceM: number; props: Record<string, any> } | null> {
  const b = around(lon, lat, 120).map((x) => x.toFixed(5)).join(',');
  const fc = await withTimeout(cached<any>('bcc:addresses', `/api/bcc/geo/property-address-locations?bbox=${b}&limit=400`, 10 * 60_000, { features: [] }, 20000), 20000, { features: [] });
  let best: any = null, bd = 150;
  for (const f of fc.features ?? []) {
    const c = f.geometry?.coordinates;
    if (!c) continue;
    const d = dist(lon, lat, c[0], c[1]);
    if (d < bd) (bd = d), (best = f);
  }
  if (!best) return null;
  const p = best.properties;
  const street = [p.unit_number && `${p.unit_number}/`, p.house_number, p.house_number && ' ', p.street_name, p.street_type && ` ${p.street_type}`, p.street_suffix && ` ${p.street_suffix}`].filter(Boolean).join('');
  return { address: `${street}, ${p.suburb ?? ''} ${p.postcode ?? ''}`.replace(/\s+/g, ' ').trim(), distanceM: Math.round(bd), props: p };
}

export const refKey = (r: EntityRef) => `${r.type}:${r.id}`;
export function dedupeLinks(links: EntityLink[], max = 80): EntityLink[] {
  const seen = new Set<string>();
  return links.filter((l) => {
    const k = `${l.rel}|${refKey(l.entity)}`;
    return !seen.has(k) && !!seen.add(k);
  }).slice(0, max);
}
