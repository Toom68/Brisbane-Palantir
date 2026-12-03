// CKAN datastore helpers (data.qld.gov.au / data.gov.au) shared by server and harvester.
import { fetchJson } from '../../lib/http.ts';
import type { FieldInfo, RecordsResponse } from '../../../../shared/types.ts';
import type { BBox, FC } from './types.ts';

const num = (col: string) => `(CASE WHEN "${col}"::text ~ '^\\s*-?[0-9]+(\\.[0-9]+)?\\s*$' THEN "${col}"::text::float END)`;
export const bboxWhere = (lat: string, lon: string, [w, s, e, n]: BBox) =>
  `${num(lat)} BETWEEN ${s} AND ${n} AND ${num(lon)} BETWEEN ${w} AND ${e}`;

export async function ckanSql(base: string, sql: string, timeoutMs = 60000): Promise<any> {
  const j = await fetchJson(`${base}/api/3/action/datastore_search_sql?sql=${encodeURIComponent(sql)}`, { timeoutMs });
  if (!j.success) throw new Error(`ckan sql: ${JSON.stringify(j.error)}`);
  return j.result;
}

export async function ckanPointsCount(base: string, rid: string, lat: string, lon: string, bbox: BBox): Promise<number> {
  const r = await ckanSql(base, `SELECT count(*) AS n FROM "${rid}" WHERE ${bboxWhere(lat, lon, bbox)}`);
  return Number(r.records[0]?.n ?? 0);
}

export async function ckanPoints(base: string, rid: string, lat: string, lon: string, bbox: BBox, cap = 5000): Promise<FC> {
  const r = await ckanSql(base, `SELECT * FROM "${rid}" WHERE ${bboxWhere(lat, lon, bbox)} LIMIT ${cap + 1}`);
  const rows: any[] = r.records;
  const features = rows.slice(0, cap).map((row) => {
    const { _id, _full_text, ...props } = row;
    return {
      type: 'Feature',
      id: _id,
      geometry: { type: 'Point', coordinates: [Number(row[lon]), Number(row[lat])] },
      properties: props,
    };
  });
  return rows.length > cap ? { type: 'FeatureCollection', features, truncated: true } : { type: 'FeatureCollection', features };
}

export async function ckanRecords(base: string, rid: string, o: { limit?: number; offset?: number; q?: string }): Promise<RecordsResponse> {
  const p = new URLSearchParams({ resource_id: rid, limit: String(o.limit ?? 100), offset: String(o.offset ?? 0) });
  if (o.q) p.set('q', o.q);
  const j = await fetchJson(`${base}/api/3/action/datastore_search?${p}`, { timeoutMs: 30000 });
  if (!j.success) throw new Error(`ckan datastore_search: ${JSON.stringify(j.error)}`);
  const fields: FieldInfo[] = (j.result.fields ?? [])
    .filter((f: any) => !f.id.startsWith('_'))
    .map((f: any) => ({ name: f.id, type: f.type }));
  const rows = (j.result.records ?? []).map(({ _id, _full_text, ...r }: any) => r);
  return { total: Number(j.result.total ?? rows.length), fields, rows };
}
