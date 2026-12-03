// Generic ArcGIS REST (FeatureServer / MapServer) helpers: layer metadata, counts, bbox/full GeoJSON queries, attribute records.
import type { FieldInfo, GeometryKind, RecordsResponse } from '../../../../shared/types.ts';
import { type BBox, type FC, type Feature, type RecQuery, getJson, pickTitle, qs } from './util.ts';

export interface ArcLayer {
  url: string; // .../FeatureServer/<id>
  name: string;
  table: boolean;
  geometry: GeometryKind;
  maxRecordCount: number;
  pagination: boolean;
  geojson: boolean;
  displayField?: string;
  fields: FieldInfo[];
  count?: number;
  stringFields: string[];
}

const GEOM: Record<string, GeometryKind> = {
  esriGeometryPoint: 'point',
  esriGeometryMultipoint: 'point',
  esriGeometryPolyline: 'line',
  esriGeometryPolygon: 'polygon',
  esriGeometryEnvelope: 'polygon',
};
const SKIP_FIELD = /^(shape|shape_(area|length)|shape__(area|length)|st_(area|length)\(shape\)|globalid|objectid_?\d*)$/i;

function toLayer(svc: string, l: any, table: boolean): ArcLayer {
  const fields: any[] = l.fields ?? [];
  return {
    url: `${svc}/${l.id}`,
    name: l.name ?? String(l.id),
    table: table || !l.geometryType,
    geometry: table || !l.geometryType ? 'none' : (GEOM[l.geometryType] ?? 'mixed'),
    maxRecordCount: Math.max(1, Math.min(Number(l.maxRecordCount) || 1000, 2000)),
    pagination: Boolean(l.advancedQueryCapabilities?.supportsPagination ?? l.supportsPagination),
    geojson: /geojson/i.test(String(l.supportedQueryFormats ?? '')),
    displayField: l.displayField || undefined,
    fields: fields
      .filter((f) => !SKIP_FIELD.test(f.name) && f.type !== 'esriFieldTypeGeometry')
      .map((f) => ({ name: f.name, label: f.alias && f.alias !== f.name ? f.alias : undefined, type: String(f.type ?? '').replace('esriFieldType', '').toLowerCase() })),
    stringFields: fields.filter((f) => f.type === 'esriFieldTypeString').map((f) => f.name).slice(0, 12),
  };
}

// All layers + tables of a service. `url` may be a service URL or a single-layer URL.
export async function serviceLayers(url: string): Promise<ArcLayer[]> {
  const m = url.match(/^(.*\/(?:Feature|Map)Server)(?:\/(\d+))?\/?$/i);
  if (!m) return [];
  const [, svc, only] = m;
  const j = await getJson(`${svc}/layers?f=json`, { timeoutMs: 45000 });
  if (j.error) throw new Error(`arcgis layers: ${j.error.message ?? JSON.stringify(j.error)}`);
  const all = [
    ...(j.layers ?? []).filter((l: any) => l.type !== 'Group Layer' && l.type !== 'Raster Layer').map((l: any) => toLayer(svc, l, false)),
    ...(j.tables ?? []).map((l: any) => toLayer(svc, l, true)),
  ];
  return only !== undefined ? all.filter((l) => l.url === `${svc}/${only}`) : all;
}

export async function layerCount(layerUrl: string, where = '1=1'): Promise<number> {
  const j = await getJson(`${layerUrl}/query?${qs({ where, returnCountOnly: true, f: 'json' })}`, { timeoutMs: 45000 });
  if (j.error) throw new Error(`arcgis count: ${j.error.message ?? JSON.stringify(j.error)}`);
  return Number(j.count ?? 0);
}

// Esri JSON geometry → GeoJSON (fallback when the server lacks f=geojson).
function esriToGeo(g: any): Feature['geometry'] {
  if (!g) return null;
  if (typeof g.x === 'number') return { type: 'Point', coordinates: [g.x, g.y] };
  if (g.points) return { type: 'MultiPoint', coordinates: g.points };
  if (g.paths) return g.paths.length === 1 ? { type: 'LineString', coordinates: g.paths[0] } : { type: 'MultiLineString', coordinates: g.paths };
  if (g.rings) return { type: 'Polygon', coordinates: g.rings };
  return null;
}

export async function arcQuery(
  layer: Pick<ArcLayer, 'url' | 'maxRecordCount' | 'pagination' | 'geojson' | 'geometry' | 'displayField' | 'name'>,
  opts: { bbox?: BBox; cap?: number; offsetDeg?: number; title?: string } = {},
): Promise<FC> {
  const cap = opts.cap ?? 5000;
  const features: Feature[] = [];
  let offset = 0;
  let truncated = false;
  for (let page = 0; page < 60; page++) {
    const n = Math.min(layer.maxRecordCount, cap - features.length);
    const params = {
      where: '1=1',
      ...(opts.bbox
        ? { geometry: opts.bbox.join(','), geometryType: 'esriGeometryEnvelope', inSR: 4326, spatialRel: 'esriSpatialRelIntersects' }
        : {}),
      outFields: '*',
      outSR: 4326,
      returnGeometry: true,
      geometryPrecision: 6,
      maxAllowableOffset: layer.geometry === 'point' || !opts.offsetDeg ? undefined : opts.offsetDeg,
      resultOffset: layer.pagination ? offset : undefined,
      resultRecordCount: layer.pagination ? n : undefined,
      f: layer.geojson ? 'geojson' : 'json',
    };
    const j = await getJson(`${layer.url}/query?${qs(params)}`, { timeoutMs: 60000 });
    if (j.error) throw new Error(`arcgis query: ${j.error.message ?? JSON.stringify(j.error)}`);
    const raw: any[] = j.features ?? [];
    for (const f of raw) {
      const props = { ...(layer.geojson ? f.properties : f.attributes) };
      const geometry = layer.geojson ? f.geometry : esriToGeo(f.geometry);
      const title = pickTitle(props, layer.displayField, opts.title ?? layer.name);
      features.push({ type: 'Feature', ...(f.id != null ? { id: f.id } : {}), geometry, properties: { title, ...props } });
    }
    const more = Boolean(j.exceededTransferLimit ?? j.properties?.exceededTransferLimit);
    if (!more || raw.length === 0) break;
    if (!layer.pagination || features.length >= cap) {
      truncated = true;
      break;
    }
    offset += raw.length;
  }
  if (features.length > cap) (features.length = cap), (truncated = true);
  return truncated ? { type: 'FeatureCollection', features, truncated } : { type: 'FeatureCollection', features };
}

export async function arcRecords(layer: ArcLayer, q: RecQuery): Promise<RecordsResponse> {
  const esc = (s: string) => s.replace(/'/g, "''").toUpperCase();
  const where = q.q && layer.stringFields.length ? layer.stringFields.map((f) => `UPPER(${f}) LIKE '%${esc(q.q!)}%'`).join(' OR ') : '1=1';
  const [total, j] = await Promise.all([
    layerCount(layer.url, where),
    getJson(
      `${layer.url}/query?${qs({
        where,
        outFields: '*',
        returnGeometry: false,
        resultOffset: layer.pagination ? q.offset : undefined,
        resultRecordCount: layer.pagination ? Math.min(q.limit, layer.maxRecordCount) : undefined,
        f: 'json',
      })}`,
      { timeoutMs: 45000 },
    ),
  ]);
  if (j.error) throw new Error(`arcgis records: ${j.error.message ?? JSON.stringify(j.error)}`);
  let rows = (j.features ?? []).map((f: any) => f.attributes);
  if (!layer.pagination) rows = rows.slice(q.offset, q.offset + q.limit);
  return { total, fields: layer.fields, rows };
}
