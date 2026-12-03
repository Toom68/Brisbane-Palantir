// Upstream data access: whole-layer exports, viewport (bbox) queries and tabular records for ODS + ArcGIS layers.
import type { FieldInfo, RecordsResponse } from '../../../../shared/types.ts';
import {
  ODS, REMOTE_CAP, STATIC_MAX_FEATURES, STATIC_MAX_JSON_CHARS, STATIC_MAX_RAW_BYTES,
  cleanFC, getJson, getTextCapped, qs, type HubRef, type Item,
} from './common.ts';

export type BBox = [number, number, number, number]; // w,s,e,n
type FC = { type: 'FeatureCollection'; features: any[]; truncated?: boolean };

const isArea = (h: HubRef) => /Polyline|Polygon/.test(h.geometryType ?? 'Polygon');

// ---- ArcGIS FeatureServer layer queries
async function hubCount(h: HubRef, extra: Record<string, string> = {}): Promise<number> {
  const j = await getJson(`${h.url}/${h.layer}/query?${qs({ where: '1=1', ...extra, returnCountOnly: true, f: 'json' })}`);
  return Number(j.count ?? 0);
}
async function hubGeo(h: HubRef, bbox: BBox | undefined, cap: number): Promise<FC> {
  const spatial: Record<string, string> = bbox
    ? { geometry: bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' }
    : {};
  const total = await hubCount(h, spatial);
  const n = Math.min(total, cap);
  const page = Math.max(1, h.maxRecordCount || 1000);
  const offsets = Array.from({ length: Math.ceil(n / page) }, (_, i) => i * page);
  const generalize = isArea(h) ? { maxAllowableOffset: bbox ? String(((bbox[2] - bbox[0]) / 2500).toPrecision(2)) : '0.000005' } : {};
  const pages: any[][] = new Array(offsets.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(bbox ? 4 : 2, offsets.length) }, async () => {
      while (next < offsets.length) {
        const i = next++;
        const q = qs({ where: '1=1', outFields: '*', outSR: 4326, f: 'geojson', geometryPrecision: 6, ...spatial, ...generalize, resultOffset: offsets[i], resultRecordCount: Math.min(page, n - offsets[i]) });
        pages[i] = (await getJson(`${h.url}/${h.layer}/query?${q}`, 120000)).features ?? [];
      }
    }),
  );
  const fc: FC = cleanFC({ features: pages.flat() });
  if (total > cap) fc.truncated = true;
  return fc;
}

// ---- ODS
const odsDs = (ds: string) => `${ODS}/catalog/datasets/${encodeURIComponent(ds)}`;
// GeoJSON export; some datasets ship a broken default order_by (HTTP 400) -> retry with an explicit one.
async function odsExport(item: Item, ds: string, params: Record<string, string | number | undefined>, maxBytes: number, timeoutMs?: number) {
  const url = (o: typeof params) => `${odsDs(ds)}/exports/geojson?${qs(o)}`;
  try {
    return await getTextCapped(url(params), maxBytes, timeoutMs);
  } catch (err) {
    const f = item.e.fields?.[0]?.name;
    if (!f || !/HTTP 400/.test(String(err))) throw err;
    return getTextCapped(url({ ...params, order_by: `\`${f}\`` }), maxBytes, timeoutMs);
  }
}

async function hubWhole(h: HubRef): Promise<FC | null> {
  if ((await hubCount(h)) > 2 * STATIC_MAX_FEATURES) return null;
  return hubGeo(h, undefined, Infinity);
}

// Whole layer as cleaned FeatureCollection. Returns null if too big for a static file.
export async function fetchWhole(item: Item): Promise<FC | null> {
  const s = item.src;
  if (s.t === 'hub') return hubWhole(s);
  if (s.special === 'latest-gauge') return latestGauge(s.ds, s.drop);
  if (s.hub) return hubWhole(s.hub); // ArcGIS copy: no daily quota (ODS is 5,000 calls/day/IP)
  const txt = await odsExport(item, s.ds, { limit: -1 }, STATIC_MAX_RAW_BYTES);
  return txt === null ? null : cleanFC(JSON.parse(txt), s.drop);
}

// Latest observation per gauge for the telemetry observations dataset (live layer).
async function latestGauge(ds: string, drop: string[]): Promise<FC> {
  const where = 'measured >= now(hours=-6)';
  const fc = cleanFC(JSON.parse((await getTextCapped(`${odsDs(ds)}/exports/geojson?${qs({ where, limit: -1 })}`, 50e6))!), drop);
  const best = new Map<string, any>();
  for (const f of fc.features) {
    const k = `${f.properties.gauge}|${f.properties.sensor_type}`;
    const cur = best.get(k);
    if (f.properties.value != null && (!cur || String(f.properties.measured) > String(cur.properties.measured))) best.set(k, f);
  }
  return { type: 'FeatureCollection', features: [...best.values()] };
}

// Viewport query (remote-geo).
export async function fetchBBox(item: Item, bbox: BBox, cap = REMOTE_CAP): Promise<FC> {
  const s = item.src;
  if (s.t === 'hub') return hubGeo(s, bbox, cap);
  if (s.hub) return hubGeo(s.hub, bbox, cap); // ArcGIS twin: server-side generalisation, much smaller payloads
  const [w, so, e, n] = bbox;
  const where = `in_bbox(${s.geoField ?? 'geo_point_2d'},${so},${w},${n},${e})`;
  const txt = await odsExport(item, s.ds, { where, limit: cap + 1 }, 300e6, 120000);
  const fc: FC = cleanFC(JSON.parse(txt ?? '{"features":[]}'), s.drop);
  if (fc.features.length > cap) {
    fc.features.length = cap;
    fc.truncated = true;
  }
  return fc;
}

// ---- Tabular records
const fieldCache = new Map<string, Promise<FieldInfo[]>>();
const hubFields = (h: HubRef) => {
  const k = `${h.url}/${h.layer}`;
  if (!fieldCache.has(k))
    fieldCache.set(k, getJson(`${k}?f=json`).then((j) => (j.fields ?? []).filter((f: any) => !/Geometry/.test(f.type)).map((f: any) => ({ name: f.name, label: f.alias, type: f.type?.replace('esriFieldType', '') })), () => []));
  return fieldCache.get(k)!;
};
const ODS_MAX_WINDOW = 10000;
export async function fetchRecords(item: Item, limit: number, offset: number, q?: string): Promise<RecordsResponse & { capped?: boolean }> {
  const s = item.src;
  const fields: FieldInfo[] = [...(item.e.fields ?? [])];
  limit = Math.max(1, Math.min(limit, 500));
  offset = Math.max(0, offset);
  if (s.t === 'ods') {
    const capped = offset + limit > ODS_MAX_WINDOW;
    limit = Math.max(0, Math.min(limit, ODS_MAX_WINDOW - offset));
    const where = q ? `search(${JSON.stringify(q.replace(/["\\]/g, ' '))})` : undefined;
    const select = fields.length ? fields.map((f) => `\`${f.name}\``).join(',') : undefined;
    const pages = Array.from({ length: Math.max(1, Math.ceil(limit / 100)) }, (_, i) => i * 100);
    const res = await Promise.all(
      pages.map((p) => getJson(`${odsDs(s.ds)}/records?${qs({ limit: Math.min(100, limit - p), offset: offset + p, where, select })}`)),
    );
    return { total: res[0].total_count ?? 0, fields, rows: limit ? res.flatMap((r) => r.results ?? []) : [], ...(capped ? { capped } : {}) };
  }
  let where = '1=1';
  if (q) {
    if (!fields.length) fields.push(...(await hubFields(s)));
    const strs = fields.filter((f) => /String/i.test(f.type ?? '')).map((f) => f.name);
    const lit = q.toUpperCase().replace(/'/g, "''");
    if (strs.length) where = strs.map((f) => `UPPER(${f}) LIKE '%${lit}%'`).join(' OR ');
  }
  const page = Math.min(limit, s.maxRecordCount || 1000);
  const [total, j] = await Promise.all([
    hubCount(s, { where }),
    getJson(`${s.url}/${s.layer}/query?${qs({ where, outFields: '*', returnGeometry: false, f: 'json', resultOffset: offset, resultRecordCount: page })}`),
  ]);
  const outFields: FieldInfo[] = fields.length ? fields : (j.fields ?? []).map((f: any) => ({ name: f.name, label: f.alias, type: f.type?.replace('esriFieldType', '') }));
  return { total, fields: outFields, rows: (j.features ?? []).map((f: any) => f.attributes) };
}

// Whole layer serialised for the disk cache; null when too big to serve statically.
export async function staticJson(item: Item): Promise<string | null> {
  const fc = await fetchWhole(item);
  if (!fc) return null;
  const json = JSON.stringify(fc);
  return json.length > STATIC_MAX_JSON_CHARS ? null : json;
}
