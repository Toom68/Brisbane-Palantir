// ArcGIS REST helpers shared by the server (bbox proxy) and the harvester (static downloads).
import { fetchJson } from '../../lib/http.ts';
import type { BBox, FC, Upstream } from './types.ts';

type ArcUp = Extract<Upstream, { type: 'arcgis' }>;

const qs = (o: Record<string, string | number | boolean | undefined>) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

export const envelopeParams = (b: BBox) => ({
  geometry: b.join(','),
  geometryType: 'esriGeometryEnvelope',
  inSR: 4326,
  spatialRel: 'esriSpatialRelIntersects',
  where: '1=1',
});

export async function arcgisCount(url: string, bbox: BBox): Promise<number> {
  const j = await fetchJson(`${url}/query?${qs({ ...envelopeParams(bbox), returnCountOnly: true, f: 'json' })}`, { timeoutMs: 60000 });
  if (j.error) throw new Error(`arcgis count: ${j.error.message ?? JSON.stringify(j.error)}`);
  return Number(j.count ?? 0);
}

// Fetch features intersecting bbox as GeoJSON (EPSG:4326), paging up to `cap` features.
export async function arcgisQuery(up: ArcUp, bbox: BBox, opts: { cap?: number; offsetDeg?: number; timeoutMs?: number } = {}): Promise<FC> {
  const cap = opts.cap ?? 5000;
  const features: any[] = [];
  let offset = 0;
  let truncated = false;
  for (;;) {
    const n = Math.min(up.pageSize, cap - features.length);
    const params = {
      ...envelopeParams(bbox),
      outFields: '*',
      outSR: 4326,
      returnGeometry: true,
      geometryPrecision: 6,
      maxAllowableOffset: up.geom === 'point' || !opts.offsetDeg ? undefined : opts.offsetDeg,
      resultOffset: up.pagination ? offset : undefined,
      resultRecordCount: up.pagination ? n : undefined,
      f: 'geojson',
    };
    const j = await fetchJson(`${up.url}/query?${qs(params)}`, { timeoutMs: opts.timeoutMs ?? 45000 });
    if (j.error) throw new Error(`arcgis query: ${j.error.message ?? JSON.stringify(j.error)}`);
    const page: any[] = j.features ?? [];
    features.push(...page);
    const more = Boolean(j.exceededTransferLimit ?? j.properties?.exceededTransferLimit);
    if (!more || page.length === 0) break;
    if (!up.pagination || features.length >= cap) {
      truncated = true;
      break;
    }
    offset += page.length;
  }
  return truncated ? { type: 'FeatureCollection', features, truncated } : { type: 'FeatureCollection', features };
}
