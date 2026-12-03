// CKAN harvesting: data.qld.gov.au (Brisbane-matching packages + statewide point datasets clipped to Brisbane) and data.gov.au.
import type { FieldInfo } from '../../../../../shared/types.ts';
import { ckanPointsCount } from '../ckan.ts';
import { fileGeo } from '../fetchers.ts';
import type { QldLayer, Upstream } from '../types.ts';
import { buildArcLayer } from './arcgis.ts';
import { BRISBANE_BBOX, fcFields, fcGeom, getJson, guessTheme, log, matchTheme, memo, minZoomFor, plain, pool, slugify, type Publish, type StageResult } from './lib.ts';

export const QLD = 'https://www.data.qld.gov.au';
export const DGOV = 'https://data.gov.au/data';

const fieldsMemo = memo<FieldInfo[] | null>('ckan-fields');
const countMemo = memo<number>('ckan-bbox-count');
const fileMemo = memo<{ count: number; geom: string; fields: FieldInfo[] } | null>('ckan-file-geo');
// Whole-package results, reused while the package's metadata_modified is unchanged (re-checked weekly).
const pkgMemo = memo<{ mod: string; at: number; idx: boolean; layer: QldLayer | null }>('ckan-package');
const WEEK = 7 * 86400e3;

export async function searchAll(base: string, params: Record<string, string>): Promise<any[]> {
  const out: any[] = [];
  for (let start = 0; ; start += 1000) {
    const p = new URLSearchParams({ ...params, rows: '1000', start: String(start) });
    const j = await getJson(`${base}/api/3/action/package_search?${p}`, { timeoutMs: 120000 });
    out.push(...j.result.results);
    if (out.length >= j.result.count || !j.result.results.length) break;
  }
  return out;
}

const LAT = /^(lat|latitude|lat_dd|y_lat|.*latitude.*|.*_lat)$/i;
const LON = /^(lon|lng|long|longitude|lon_dd|x_long|.*longitude.*|.*_lon|.*_lng|.*_long)$/i;
const pickCol = (fields: FieldInfo[], re: RegExp) => fields.find((f) => re.test(f.name) && !/^(geo_point|shape)/i.test(f.name))?.name;
const date = (r: any) => String(r.last_modified ?? r.metadata_modified ?? r.created ?? '');
const latest = <T>(rs: T[]) => [...rs].sort((a, b) => date(b).localeCompare(date(a)));

async function dsFields(base: string, rid: string): Promise<FieldInfo[] | null> {
  return fieldsMemo.get(`${base}|${rid}`, async () => {
    try {
      const j = await getJson(`${base}/api/3/action/datastore_search?resource_id=${rid}&limit=0`, { timeoutMs: 30000 }, 1);
      return (j.result.fields as any[]).filter((f) => !f.id.startsWith('_')).map((f) => ({ name: f.id, type: f.type }));
    } catch {
      return null;
    }
  });
}

const ORG_THEME: [RegExp, string][] = [
  [/education|school|grammar/i, 'Education'],
  [/health/i, 'Health'],
  [/police|justice|corrective|youth justice|fire|legal aid|ombudsman/i, 'Community and Safety'],
  [/transport|main roads/i, 'Transport'],
  [/archives|state library/i, 'History and Culture'],
  [/environment|parks/i, 'Environment'],
  [/geological|resources|mines/i, 'Geoscience'],
  [/treasury|trade|employment|business|qleave|building and construction/i, 'Economy'],
  [/reconstruction|disaster/i, 'Hazards'],
  [/housing|planning|state development|infrastructure/i, 'Property and Planning'],
];
const orgTheme = (org: string) => ORG_THEME.find(([re]) => re.test(org))?.[1] ?? 'Government';

const RES_ARC = /\/(MapServer|FeatureServer)\/\d+\/?$/i;

interface PkgOpts {
  base: string;
  prefix: string; // id prefix
  mustInclude: boolean; // emit table/link entry even when not mappable
  sourceName: (p: any) => string;
  skipArcgis?: boolean;
  spatialIndex?: Map<string, QldLayer>; // normalised title -> QLD spatial services layer
}

// QSpatial catalogue packages only link to a download form; match them to the live ArcGIS layer by name.
export const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(queensland|qld|series|version \d+(\.\d+)?)\b/g, '')
    .replace(/[^a-z0-9]/g, '')
    .replace(/s$/, '');
export function spatialIndex(layers: QldLayer[]): Map<string, QldLayer> {
  const m = new Map<string, QldLayer>();
  const dup = new Set<string>();
  for (const l of layers) {
    const k = normName(l.title);
    if (k.length < 6) continue;
    if (m.has(k)) dup.add(k);
    else m.set(k, l);
  }
  for (const k of dup) m.delete(k);
  return m;
}
function matchSpatial(p: any, idx: Map<string, QldLayer>): QldLayer | undefined {
  const names = [p.title, ...(p.resources ?? []).map((r: any) => decodeURIComponent(String(r.url ?? '').match(/[?&]q=([^&]+)/)?.[1] ?? '').replace(/"/g, ''))].filter(Boolean);
  for (const n of names) {
    const hit = idx.get(normName(n));
    if (hit) return hit;
  }
  return undefined;
}

export async function buildPackage(p: any, o: PkgOpts): Promise<QldLayer | null> {
  const slug = `${o.prefix}${slugify(p.name, 90)}`;
  const org = p.organization?.title ?? '';
  const tags: string[] = (p.tags ?? []).map((t: any) => t.display_name ?? t.name).slice(0, 8);
  const title = String(p.title ?? p.name).trim();
  const entry: QldLayer = {
    id: `qld:${slug}`,
    provider: 'qld',
    source: o.sourceName(p),
    title,
    description: plain(p.notes),
    theme: /archives|state library/i.test(org) ? 'History and Culture' : (matchTheme(title) ?? guessTheme(tags.join(' '), orgTheme(org))),
    kind: 'table',
    geometry: 'none',
    sourceUrl: `${o.base}/dataset/${p.name}`,
    updated: p.metadata_modified ? new Date(p.metadata_modified + (/[zZ]|[+-]\d\d:?\d\d$/.test(p.metadata_modified) ? '' : 'Z')).toISOString() : undefined,
    tags: [...tags, ...(org ? [org] : [])],
  };
  const resources: any[] = latest(p.resources ?? []);
  const ds = resources.filter((r) => r.datastore_active);

  // 1) records via datastore (latest datastore-enabled resource)
  let rec: { rid: string; fields: FieldInfo[] } | undefined;
  for (const r of ds.slice(0, 3)) {
    const f = await dsFields(o.base, r.id);
    if (f?.length) {
      rec = { rid: r.id, fields: f };
      break;
    }
  }
  if (rec) {
    entry._rec = { type: 'ckan-ds', base: o.base, resourceId: rec.rid };
    entry.recordsUrl = `/api/qld/records/${slug}`;
    entry.fields = rec.fields.slice(0, 80);
  }

  // 2) geometry: lat/lon columns in a datastore resource
  for (const r of ds.slice(0, 3)) {
    const f = rec && r.id === rec.rid ? rec.fields : await dsFields(o.base, r.id);
    const lat = f && pickCol(f, LAT);
    const lon = f && pickCol(f, LON);
    if (!lat || !lon) continue;
    const n = await countMemo.get(`${o.base}|${r.id}|${lat}|${lon}|${r.last_modified ?? ""}`, () => ckanPointsCount(o.base, r.id, lat, lon, BRISBANE_BBOX).catch(() => 0));
    if (!n) continue;
    const up: Upstream = { type: 'ckan-sql', base: o.base, resourceId: r.id, lat, lon };
    const common = { ...entry, geometry: 'point' as const, featureCount: n, fields: f!.slice(0, 80), _geo: up };
    if (n <= 5000) return { ...common, kind: 'static-geo', dataUrl: `/api/qld/geo/${slug}` };
    return { ...common, kind: 'remote-geo', minZoom: minZoomFor(n), dataUrl: `/api/qld/bbox/${slug}` };
  }

  // 3) geometry: GeoJSON / KML files (small ones only; probed once per file version, data fetched lazily)
  for (const r of resources) {
    const fmt = String(r.format ?? '').toLowerCase();
    const url = String(r.url ?? '');
    const isKml = fmt === 'kml' || /\.kml(\?|$)/i.test(url);
    const isGeojson = fmt === 'geojson' || /\.geojson(\?|$)/i.test(url);
    if (!isKml && !isGeojson) continue;
    if (r.size && Number(r.size) > 20e6) continue;
    const format = isKml ? 'kml' : 'geojson';
    const info = await fileMemo.get(`${url}|${r.last_modified ?? ''}`, async () => {
      try {
        const fc = await fileGeo(url, format);
        return fc.features.length ? { count: fc.features.length, geom: fcGeom(fc), fields: fcFields(fc) } : null;
      } catch (err) {
        log('file geo failed', url.slice(0, 120), String((err as Error).message).slice(0, 100));
        return null;
      }
    });
    if (!info) continue;
    return { ...entry, kind: 'static-geo', geometry: info.geom as any, featureCount: info.count, dataUrl: `/api/qld/geo/${slug}`, fields: entry.fields ?? info.fields, _geo: { type: 'file-url', url, format } };
  }

  // 4) geometry: ArcGIS REST layer resource
  if (!o.skipArcgis)
    for (const r of resources) {
      const raw = String(r.url ?? '').split('?')[0].replace('/arcgis/services/', '/arcgis/rest/services/').replace(/\/(WMSServer|WFSServer)$/i, '').replace(/\/$/, '');
      const svc = /\/(MapServer|FeatureServer)$/i.test(raw);
      if (!svc && !RES_ARC.test(raw)) continue;
      try {
        // service-level link: try its first few feature layers
        const urls = svc ? ((await getJson(`${raw}?f=json`, { timeoutMs: 30000 }, 1)).layers ?? []).filter((x: any) => !x.subLayerIds).slice(0, 8).map((x: any) => `${raw}/${x.id}`) : [raw];
        for (const url of urls) {
          const l = await buildArcLayer({ slug, url, source: entry.source, title, description: entry.description, theme: entry.theme, sourceUrl: entry.sourceUrl, tags: entry.tags }).catch(() => null);
          if (l) return { ...l, updated: l.updated ?? entry.updated, recordsUrl: entry.recordsUrl, _rec: entry._rec };
        }
      } catch (err) {
        log('arcgis resource failed', raw, String((err as Error).message).slice(0, 100));
      }
    }

  const hit = o.spatialIndex && matchSpatial(p, o.spatialIndex);
  if (hit) {
    const { id, title: _t, description: _d, source: _s, sourceUrl: _u, tags: _g, theme: _th, updated: _up, ...geo } = hit;
    return { ...entry, ...geo, fields: geo.fields ?? entry.fields, recordsUrl: entry.recordsUrl, _rec: entry._rec, tags: [...(entry.tags ?? []), `layer:${id}`] };
  }
  if (!o.mustInclude) return null;
  if (!rec) entry.tags = [...(entry.tags ?? []), 'link-only'];
  return entry;
}

async function packageLayer(p: any, o: PkgOpts): Promise<QldLayer | null> {
  const mod = String(p.metadata_modified ?? '');
  const idx = Boolean(o.spatialIndex?.size);
  const v = await pkgMemo.get(
    `${o.base}|${p.id}|${o.mustInclude ? 'm' : 's'}`,
    async () => ({ mod, at: Date.now(), idx, layer: await buildPackage(p, o) }),
    (c) => c.mod === mod && Date.now() - c.at < WEEK && (c.idx || !idx),
  );
  return v.layer;
}

const qldSource = (p: any) => {
  const org = p.organization?.title ?? '';
  return !org ? 'Queensland Government' : /queensland|brisbane|state library|state archives/i.test(org) ? org : `Queensland Government (${org})`;
};

export async function harvestDataQld(spatial: QldLayer[], publish: Publish = () => {}): Promise<StageResult> {
  const failures: string[] = [];
  const NOT_BCC = '-organization:brisbane-city-council';
  const NOT_GSQ = '-organization:geological-survey-of-queensland';
  const must = new Map<string, any>();
  for (const [q, fq] of [
    ['brisbane', NOT_BCC],
    ['"south east queensland"', `${NOT_BCC} AND ${NOT_GSQ}`],
    ['"moreton bay"', `${NOT_BCC} AND ${NOT_GSQ}`],
    ['"greater brisbane"', `${NOT_BCC} AND ${NOT_GSQ}`],
    ['seq', `${NOT_BCC} AND ${NOT_GSQ}`],
  ]) {
    const ps = await searchAll(QLD, { q, fq });
    for (const p of ps) must.set(p.id, p);
    log(`data.qld q=${q}: ${ps.length} (total must-include ${must.size})`);
  }
  // Statewide datasets that may hold Brisbane points/features (lat/lon CSVs, KML/GeoJSON files).
  const state = (await searchAll(QLD, { q: '*:*', fq: `${NOT_BCC} AND ${NOT_GSQ} AND res_format:(CSV OR KML OR GeoJSON OR XLSX OR JSON)` })).filter((p) => !must.has(p.id));
  log(`data.qld statewide candidates: ${state.length}`);
  const opts = { base: QLD, prefix: '', sourceName: qldSource, spatialIndex: spatialIndex(spatial) };
  let done = 0;
  const tick = () => ++done % 100 === 0 && log(`data.qld packages ${done}/${must.size + state.length}`);
  const a = await pool([...must.values()], 4, async (p) => {
    try {
      return await packageLayer(p, { ...opts, mustInclude: true });
    } catch (err) {
      failures.push(`${p.name}: ${(err as Error).message}`);
      return null;
    } finally {
      tick();
    }
  });
  publish(a.filter((l): l is QldLayer => Boolean(l)));
  const b = await pool(state, 4, async (p) => {
    try {
      return await packageLayer(p, { ...opts, mustInclude: false, skipArcgis: true });
    } catch (err) {
      failures.push(`${p.name}: ${(err as Error).message}`);
      return null;
    } finally {
      tick();
    }
  });
  for (const m of [fieldsMemo, countMemo, fileMemo, pkgMemo]) m.save();
  return { layers: [...a, ...b].filter((l): l is QldLayer => Boolean(l)), failures };
}

export async function harvestDataGovAu(): Promise<StageResult> {
  const failures: string[] = [];
  const ps = (await searchAll(DGOV, { q: 'brisbane OR "moreton bay" OR "south east queensland"' })).filter((p) => {
    const org = p.organization?.name ?? '';
    if (/datansw|queensland-government|brisbane-city-council|nsw-/.test(org)) return false; // NSW, or mirrors of data.qld / BCC
    return /brisbane|moreton|south[- ]east queensland|\bseq\b/i.test(`${p.title}`) && !/brisbane water/i.test(p.title);
  });
  log(`data.gov.au candidates: ${ps.length}`);
  const res = await pool(ps, 4, async (p) => {
    try {
      // research/marine catalogue records (AODN, CSIRO, GA map sheets...) are only kept when they are actually mappable/queryable
      const research = /ocean data|csiro|geoscience australia|terrestrial ecosystem|marine observing|bioregional|curtin|national university|marlin/i.test(p.organization?.title ?? '');
      return await packageLayer(p, { base: DGOV, prefix: 'dgov-', mustInclude: !research, sourceName: (x) => x.organization?.title ?? 'data.gov.au' });
    } catch (err) {
      failures.push(`${p.name}: ${(err as Error).message}`);
      return null;
    }
  });
  for (const m of [fieldsMemo, countMemo, fileMemo, pkgMemo]) m.save();
  return { layers: res.filter((l): l is QldLayer => Boolean(l)), failures };
}
