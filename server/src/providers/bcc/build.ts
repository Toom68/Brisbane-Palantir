// Builds the merged BCC manifest (ODS portal + Spatial Brisbane ArcGIS Hub) used by the provider and the harvester.
import type { FieldInfo, GeometryKind, LayerEntry } from '../../../../shared/types.ts';
import {
  ARCHIVE_THEME, HUB_SEARCH, HUB_SITE, ODS, ODS_SITE, STATIC_MAX_FEATURES,
  colorFor, getJson, minZoomFor, normTitle, pool, qs, slug, stripHtml,
  type HubRef, type Item, type Manifest, type Src,
} from './common.ts';

export interface HubLayerMeta { id: number; name: string; geometryType?: string; table?: boolean; count?: number; fields?: FieldInfo[] }
export interface HubServiceMeta { maxRecordCount: number; layers: HubLayerMeta[]; fetched: string; error?: string }
export type HubMeta = Record<string, HubServiceMeta>; // keyed by FeatureServer url

const SOURCE = 'Brisbane City Council';
const isSuperseded = (t: string) => /^\s*\[superseded\]/i.test(t);

export const fetchOdsCatalog = () => getJson<any[]>(`${ODS}/catalog/exports/json`, 120000);

export async function fetchHubItems(log: (s: string) => void = () => {}): Promise<any[]> {
  // sortBy is required: without it the paging is unstable (duplicates + missing items).
  let url: string | undefined = `${HUB_SEARCH}?limit=100&sortBy=properties.created`;
  const byId = new Map<string, any>();
  while (url) {
    const j: any = await getJson(url);
    for (const f of j.features ?? []) byId.set(f.id, f);
    url = j.links?.find((l: any) => l.rel === 'next')?.href;
    log(`hub search: ${byId.size}/${j.numberMatched}`);
  }
  return [...byId.values()];
}

const esriType = (t?: string) => t?.replace('esriFieldType', '');
const toFields = (fs: any[] | undefined): FieldInfo[] | undefined =>
  fs
    ?.filter((f) => !/Geometry/.test(f.type) && !/^shape__(area|length)$/i.test(f.name))
    .map((f) => ({ name: f.name, label: f.alias !== f.name ? f.alias : undefined, type: esriType(f.type) }));

export async function fetchHubServiceMeta(url: string, withFields: boolean): Promise<HubServiceMeta> {
  const info = await getJson(`${url}?f=json`);
  const layers: HubLayerMeta[] = [
    ...(info.layers ?? []).map((l: any) => ({ id: l.id, name: l.name, geometryType: l.geometryType })),
    ...(info.tables ?? []).map((l: any) => ({ id: l.id, name: l.name, table: true })),
  ];
  if (layers.length) {
    try {
      const defs = JSON.stringify(Object.fromEntries(layers.map((l) => [l.id, '1=1'])));
      const c = await getJson(`${url}/query?${qs({ layerDefs: defs, returnCountOnly: true, f: 'json' })}`);
      for (const x of c.layers ?? []) {
        const l = layers.find((l) => l.id === x.id);
        if (l) l.count = x.count;
      }
    } catch {}
    if (withFields) {
      try {
        const d = await getJson(`${url}/layers?f=json`);
        for (const x of [...(d.layers ?? []), ...(d.tables ?? [])]) {
          const l = layers.find((l) => l.id === x.id);
          if (l) l.fields = toFields(x.fields);
        }
      } catch {}
    }
  }
  return { maxRecordCount: info.maxRecordCount ?? 1000, layers, fetched: new Date().toISOString() };
}

// Fills `meta` for every hub item service (resumable: existing entries without error are kept).
export async function fetchHubMeta(items: any[], meta: HubMeta, opts: { concurrency?: number; refresh?: boolean; log?: (s: string) => void; save?: () => void } = {}) {
  // Incremental: only services that are new, errored, or whose hub item was modified since we last looked.
  const stale = (it: any) => {
    const m = meta[it.properties.url];
    return !m || !!m.error || (it.properties.modified ?? 0) > Date.parse(m.fetched);
  };
  const todo = items.filter((it) => it.properties.url && (opts.refresh || stale(it)));
  opts.log?.(`hub meta: ${todo.length} of ${items.length} services need (re)fetching`);
  let done = 0;
  await pool(todo, opts.concurrency ?? 4, async (it) => {
    const url = it.properties.url as string;
    try {
      meta[url] = await fetchHubServiceMeta(url, !isSuperseded(it.properties.title));
    } catch (err) {
      meta[url] = { maxRecordCount: 1000, layers: [], fetched: new Date().toISOString(), error: String((err as Error).message ?? err) };
    }
    if (++done % 50 === 0 || done === todo.length) {
      opts.log?.(`hub meta: ${done}/${todo.length}`);
      opts.save?.();
    }
  });
}

const GEOM: Record<string, GeometryKind> = {
  Point: 'point', MultiPoint: 'point', LineString: 'line', MultiLineString: 'line', Polygon: 'polygon', MultiPolygon: 'polygon',
  esriGeometryPoint: 'point', esriGeometryMultipoint: 'point', esriGeometryPolyline: 'line', esriGeometryPolygon: 'polygon',
};
function geomKind(types: string[]): GeometryKind {
  const ks = new Set(types.map((t) => GEOM[t] ?? 'mixed'));
  return ks.size === 1 ? [...ks][0] : ks.size === 0 ? 'mixed' : 'mixed';
}

function hubTheme(tags: string[], title: string): string {
  const t = `${tags.join(' ')} ${title}`.toLowerCase();
  if (/flood|environment|vegetation|waterway|contour|spot height|wetland|biodiversity/.test(t)) return 'Environment';
  if (/traffic|parking|road|bicycle|bikeway|cycling|transport/.test(t)) return 'Transport, Parking and Walking';
  if (/park|recreation/.test(t)) return 'Parks and Recreation';
  if (/asset|facilit|stormwater/.test(t)) return 'Assets and Facilities';
  return 'Property and Planning';
}

const LIVE_FREQ: Record<string, number> = { 'near real time': 300, daily: 900 };
const SPECIAL_LIVE: Record<string, 'latest-gauge'> = { 'telemetry-sensors-rainfall-and-stream-heights-observations': 'latest-gauge' };

export function buildManifest(ods: any[], hubItems: any[], meta: HubMeta): Manifest {
  const items: Item[] = [];
  const hubById = new Map(hubItems.map((h) => [h.id, h]));
  const claimed = new Set<string>(); // `${url}#${layer}`
  const themeByHubItem = new Map<string, string>();
  const odsByTitle = new Map(ods.map((x) => [normTitle(x.metas.default.title ?? ''), x]));

  const hubRef = (url: string, l: HubLayerMeta): HubRef => ({ url, layer: l.id, maxRecordCount: meta[url]?.maxRecordCount ?? 1000, geometryType: l.geometryType });

  // ---- ODS datasets
  for (const x of ods) {
    const m = x.metas.default;
    const ds: string = x.dataset_id;
    const n: number = m.records_count ?? 0;
    const theme: string = m.theme?.[0] ?? 'Other';
    const geoFs = (x.fields ?? []).filter((f: any) => /^geo_(shape|point_2d)$/.test(f.type));
    const geo = x.features?.includes('geo') && geoFs.length > 0;
    const fields: FieldInfo[] = (x.fields ?? [])
      .filter((f: any) => !geoFs.includes(f))
      .map((f: any) => ({ name: f.name, label: f.label !== f.name ? f.label : undefined, type: f.type }));
    // ArcGIS twin from "data-and-resources" links (hub.arcgis.com/maps/<item>_<layer>)
    const links = [...JSON.stringify(x.metas['data-and-resources'] ?? {}).matchAll(/hub\.arcgis\.com\/(?:maps|datasets)\/([0-9a-f]{32})(?:_(\d+))?/g)];
    let twin: { ref: HubRef; l: HubLayerMeta; item: any } | undefined;
    for (const [, itemId, layer] of links) {
      const it = hubById.get(itemId);
      if (it) themeByHubItem.set(itemId, theme);
      const sm: HubServiceMeta | undefined = it ? meta[it.properties.url] : undefined;
      if (!sm) continue;
      const titleEq = normTitle(it.properties.title) === normTitle(m.title ?? '');
      const l = layer !== undefined ? sm.layers.find((l) => l.id === Number(layer)) : titleEq && sm.layers.length === 1 ? sm.layers[0] : undefined;
      if (l && !twin) twin = { ref: hubRef(it.properties.url, l), l, item: it };
    }
    if (!twin) {
      const it = hubItems.find((h) => normTitle(h.properties.title) === normTitle(m.title ?? ''));
      const sm: HubServiceMeta | undefined = it ? meta[it.properties.url] : undefined;
      if (sm?.layers.length === 1) twin = { ref: hubRef(it.properties.url, sm.layers[0]), l: sm.layers[0], item: it };
    }

    let src: Src;
    let kind: LayerEntry['kind'];
    let geometry: GeometryKind;
    let count = n;
    let refreshSeconds: number | undefined;
    const special = SPECIAL_LIVE[ds];
    if (n === 0 && twin && (twin.l.count ?? 0) > 0) {
      // ODS shell without records (e.g. overland flow): serve the ArcGIS layer instead.
      src = { t: 'hub', ...twin.ref, ...(twin.l.table ? { table: true } : {}) };
      count = twin.l.count!;
      geometry = twin.l.table ? 'none' : geomKind([twin.l.geometryType ?? '']);
      kind = twin.l.table ? 'table' : count <= STATIC_MAX_FEATURES ? 'static-geo' : 'remote-geo';
      claimed.add(`${twin.ref.url}#${twin.l.id}`);
    } else {
      const geoField = (geoFs.find((f: any) => f.type === 'geo_shape') ?? geoFs[0])?.name;
      src = { t: 'ods', ds, geoField, drop: geoFs.map((f: any) => f.name), ...(geo && twin && !twin.l.table ? { hub: twin.ref } : {}), ...(special ? { special } : {}) };
      if (!geo) {
        kind = 'table';
        geometry = 'none';
      } else {
        const gt: string[] = m.geometry_types ?? [];
        geometry = gt.length ? geomKind(gt) : geoFs.every((f: any) => f.type === 'geo_point_2d') ? 'point' : 'mixed';
        const freq = x.metas.custom?.['update-frequency-custom'];
        if (special) (kind = 'live'), (refreshSeconds = 300);
        else if (n <= STATIC_MAX_FEATURES && LIVE_FREQ[freq]) (kind = 'live'), (refreshSeconds = LIVE_FREQ[freq]);
        else kind = n <= STATIC_MAX_FEATURES ? 'static-geo' : 'remote-geo';
      }
      // The twin is a duplicate unless ODS only holds a different-shaped view of it (e.g. a table of a geo layer).
      if (twin && (n === 0 || geo === !twin.l.table)) claimed.add(`${twin.ref.url}#${twin.l.id}`);
    }
    const key = ds;
    items.push({
      key,
      src,
      e: {
        id: `bcc:${ds}`,
        source: SOURCE,
        provider: 'bcc',
        title: (m.title ?? ds) + (special === 'latest-gauge' ? ' (latest reading per gauge)' : ''),
        description: stripHtml(m.description),
        theme,
        kind,
        geometry,
        featureCount: special ? undefined : count,
        ...(kind !== 'table' ? { dataUrl: `/api/bcc/geo/${key}` } : {}),
        recordsUrl: `/api/bcc/records/${key}`,
        ...(kind === 'remote-geo' ? { minZoom: minZoomFor(count) } : {}),
        ...(refreshSeconds ? { refreshSeconds } : {}),
        color: colorFor(ds),
        fields: src.t === 'hub' ? twin?.l.fields : fields,
        sourceUrl: `${ODS_SITE}/${ds}/`,
        updated: m.data_processed ?? m.modified ?? undefined,
        tags: (m.keyword ?? []).slice(0, 15),
      },
    });
  }

  // Title-level claims: a single-layer hub service whose title equals a populated ODS dataset.
  for (const it of hubItems) {
    const x = odsByTitle.get(normTitle(it.properties.title));
    const sm = meta[it.properties.url];
    if (x && (x.metas.default.records_count ?? 0) > 0 && sm?.layers.length === 1) claimed.add(`${it.properties.url}#${sm.layers[0].id}`);
    if (x && !themeByHubItem.has(it.id)) themeByHubItem.set(it.id, x.metas.default.theme?.[0] ?? 'Other');
  }

  // ---- Hub layers not covered by ODS
  for (const it of hubItems) {
    const p = it.properties;
    const url: string | undefined = p.url;
    if (!url || !/FeatureServer/.test(url)) continue;
    const svc = url.match(/services\/([^/]+)\/FeatureServer/)?.[1] ?? it.id;
    const sm = meta[url];
    const layers: HubLayerMeta[] = sm?.layers.length ? sm.layers : [{ id: 0, name: p.title }];
    const sup = isSuperseded(p.title);
    for (const l of layers) {
      if (claimed.has(`${url}#${l.id}`)) continue;
      const multi = layers.length > 1;
      const s = slug(svc) + (multi ? `-${l.id}` : '');
      const key = `hub.${s}`;
      const title = !multi ? p.title : l.name.startsWith('[') || l.name.startsWith(p.title) ? l.name : `${p.title} — ${l.name}`;
      const count = l.count;
      const kind: LayerEntry['kind'] = l.table ? 'table' : sup || count === undefined || count > STATIC_MAX_FEATURES ? 'remote-geo' : 'static-geo';
      const ver = p.title.match(/(City Plan \d{4})(?: — (v[\d.]+)[–-](\d{4}))?/);
      const tags: string[] = sup ? ['superseded', ...(ver ? ver.slice(1).filter(Boolean) : [])] : (p.tags ?? []).slice(0, 15);
      items.push({
        key,
        src: { t: 'hub', url, layer: l.id, maxRecordCount: sm?.maxRecordCount ?? 1000, geometryType: l.geometryType, ...(l.table ? { table: true } : {}) },
        e: {
          id: `bcc:hub:${s}`,
          source: SOURCE,
          provider: 'bcc',
          title,
          description: stripHtml(p.snippet || p.description),
          theme: sup ? ARCHIVE_THEME : themeByHubItem.get(it.id) ?? hubTheme(p.tags ?? [], p.title),
          kind,
          geometry: l.table ? 'none' : l.geometryType ? geomKind([l.geometryType]) : 'mixed',
          featureCount: count,
          ...(kind !== 'table' ? { dataUrl: `/api/bcc/geo/${key}` } : {}),
          recordsUrl: `/api/bcc/records/${key}`,
          ...(kind === 'remote-geo' ? { minZoom: minZoomFor(count) } : {}),
          color: colorFor(s),
          fields: l.fields,
          sourceUrl: `${HUB_SITE}/datasets/${it.id}_${l.id}/about`,
          updated: p.modified ? new Date(p.modified).toISOString() : undefined,
          tags,
        },
      });
    }
  }
  return { built: new Date().toISOString(), items };
}
