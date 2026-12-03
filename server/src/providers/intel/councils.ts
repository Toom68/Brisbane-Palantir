// Neighbouring SEQ council open-data portals: ArcGIS Hub sites (Moreton Bay, Logan, Redland, Sunshine Coast, Gold Coast)
// and data.gov.au CKAN organisations (Ipswich, Noosa, Gold Coast non-hub tables). Every dataset becomes a catalog entry:
// ArcGIS layers → static-geo / remote-geo / table, CSVs → table, GeoJSON/KML downloads → static-geo, anything else →
// a 'table' listing the downloadable files. Manifests are built from the portal APIs and cached in the intel-meta DiskCache.
import type { LayerEntry, RecordsResponse } from '../../../../shared/types.ts';
import { type ArcLayer, arcQuery, arcRecords, layerCount, serviceLayers } from './arcgis.ts';
import { csvTable, geojsonFrom, kmlFrom, type Table } from './formats.ts';
import { TtlCache } from '../../lib/http.ts';
import {
  type FC,
  type Feature,
  type IntelLayer,
  type Props,
  UA,
  pickTitle,
  cachedJson,
  colorFor,
  getBuffer,
  getCount,
  getJson,
  mapLimit,
  metaCache,
  minZoomFor,
  pageRows,
  registerLoader,
  slugify,
  stripHtml,
  tableCache,
} from './util.ts';

interface Council {
  key: string;
  name: string;
  short: string;
  hub?: string;
  ckanOrg?: string;
  ckanSkipUrl?: RegExp; // CKAN packages already covered by the council's hub
}

export const COUNCILS: Council[] = [
  { key: 'moretonbay', name: 'City of Moreton Bay', short: 'Moreton Bay', hub: 'https://datahub.moretonbay.qld.gov.au' },
  { key: 'logan', name: 'Logan City Council', short: 'Logan', hub: 'https://data-logancity.opendata.arcgis.com' },
  { key: 'redland', name: 'Redland City Council', short: 'Redland', hub: 'https://opendata.redland.qld.gov.au' },
  { key: 'sunshinecoast', name: 'Sunshine Coast Council', short: 'Sunshine Coast', hub: 'https://data.sunshinecoast.qld.gov.au' },
  {
    key: 'goldcoast',
    name: 'City of Gold Coast',
    short: 'Gold Coast',
    hub: 'https://data-goldcoast.opendata.arcgis.com',
    ckanOrg: 'city-of-gold-coast',
    ckanSkipUrl: /opendata\.arcgis\.com|arcgis\/rest\/services/i,
  },
  { key: 'ipswich', name: 'Ipswich City Council', short: 'Ipswich', ckanOrg: 'city-of-ipswich' },
  { key: 'noosa', name: 'Noosa Shire Council', short: 'Noosa', ckanOrg: 'noosa-shire-council' },
];

type Src =
  | { t: 'arc'; layer: ArcLayer }
  | { t: 'csv'; url: string }
  | { t: 'csvgeo'; url: string; lat: string; lon: string }
  | { t: 'geojson'; url: string }
  | { t: 'kml'; url: string }
  | { t: 'files'; rows: { name: string; format: string; url: string; size?: number | null }[] };
interface Item { entry: LayerEntry; src: Src }
interface Manifest { built: string; council: string; items: Item[]; errors: string[] }

const STATIC_MAX = { point: 8000, other: 3000 };
const MAX_DL = 25 * 1024 * 1024; // largest single resource we will proxy (CSV / GeoJSON / KML)

// ---- theme classification -------------------------------------------------------------------------
const THEMES: [RegExp, string][] = [
  [/flood|storm ?tide|bushfire|hazard|erosion|inundation|landslide|evacuat|disaster|tsunami|overland flow|sea level|drainage problem/i, 'Hazards'],
  [/crime|graffiti|infringement|parking fine|cctv|safety camera/i, 'Crime'],
  [/school|education|kindergarten|childcare|universit|tafe/i, 'Education'],
  [/health|hospital|sharps|immunis|medical|food business/i, 'Health'],
  [/population|census|demograph|resident survey|household/i, 'Demographics'],
  [/boundar|division|electoral|suburb|localit|ward\b|lga\b|planning area/i, 'Boundaries'],
  [/budget|spend|contract|procure|tender|payment|business|economic|revenue|rates|grant|tourism|visitor|event/i, 'Economy'],
  [/councillor|governance|meeting|election|right to information|complaint|customer request|request/i, 'Government'],
  [/road|street|path|cycle|bike|trail|footpath|transport|parking|bus|traffic|bridge|kerb|signage|car park|jetty|boat ramp|pontoon|wharf|ferry|speed/i, 'Transport'],
  [/water main|sewer|stormwater|drain|pipe|hydrant|valve|pump|asset|waste|recycl|bin|lighting|street ?light|electric|culvert|pit\b|manhole|maintenance hole|reservoir|treatment/i, 'Infrastructure'],
  [/zone|zoning|overlay|planning scheme|city plan|development|precinct|lot\b|property|cadastr|heritage|land use|building|subdivision|infrastructure charges|priority infrastructure|structure plan/i, 'Property and Planning'],
  [/park|tree|vegetation|koala|habitat|environment|wetland|creek|catchment|bushland|conservation|beach|dog|reserve|wildlife|fauna|flora|weed|coast|dune|biodiversity|water quality|landfill|hydrograph|bathymetr|survey/i, 'Environment'],
  [/library|community|hall|facilit|toilet|playground|sport|venue|cemeter|art\b|arts|bbq|shelter|picnic|pool|aquatic|youth|senior|disabilit|wifi|halls/i, 'Community and Safety'],
  [/aerial|imagery|ortho|lidar|elevation|contour|dem\b/i, 'Environment'],
];
// Classify by title first, then title + tags, then description (parent descriptions are shared by many layers).
export function themeFor(title: string, tags: string[] = [], desc = '', fallback = 'Community and Safety') {
  for (const text of [title, `${title} ${tags.join(' ')}`, desc.slice(0, 300)]) for (const [re, t] of THEMES) if (re.test(text)) return t;
  return fallback;
}
const ARCHIVE = /superseded|archiv|historic(al)?\b|\bretired\b|deprecated|\bprevious\b|\bformer\b|\bold planning scheme|\(obsolete\)/i;

// ---- manifest builders -----------------------------------------------------------------------------
function arcItem(c: Council, l: ArcLayer, base: { title: string; desc: string; tags: string[]; sourceUrl: string; updated?: string; idBase: string; multi: boolean; archive: boolean }): Item {
  const lname = (l.name ?? '').replace(/_/g, ' ').trim();
  const descriptive = lname.split(/\s+/).length >= 2 && lname.length >= 10 && !/^(layer|points?|lines?|polygons?|features?|table)\b/i.test(lname);
  const title = !base.multi || !lname || lname.toLowerCase() === base.title.toLowerCase() ? base.title : descriptive && !base.archive ? lname : `${base.title}: ${lname}`;
  if (base.multi && descriptive && !base.desc.startsWith('Part of')) base = { ...base, desc: `Part of "${base.title}". ${base.desc}`.slice(0, 400) };
  const count = l.count;
  const max = l.geometry === 'point' ? STATIC_MAX.point : STATIC_MAX.other;
  const kind: LayerEntry['kind'] = l.table ? 'table' : count !== undefined && count <= max ? 'static-geo' : 'remote-geo';
  const id = `intel:${c.key}-${base.idBase}${base.multi ? `-${l.url.split('/').pop()}` : ''}`;
  const theme = base.archive ? `Archive — ${c.short}` : themeFor(title, base.tags, base.desc);
  return {
    src: { t: 'arc', layer: l },
    entry: {
      id,
      source: c.name,
      provider: 'intel',
      title: `${title} (${c.short})`,
      description: base.desc || `${title} published by ${c.name}.`,
      theme,
      kind,
      geometry: l.geometry,
      featureCount: count,
      ...(kind === 'remote-geo' ? { minZoom: minZoomFor(count) } : {}),
      color: colorFor(id),
      fields: l.fields.slice(0, 60),
      sourceUrl: base.sourceUrl,
      updated: base.updated,
      tags: [c.short, ...(base.archive ? ['superseded'] : []), ...base.tags.slice(0, 12)],
    },
  };
}

function plainItem(c: Council, src: Src, o: { id: string; title: string; desc: string; tags: string[]; sourceUrl: string; updated?: string; archive: boolean; kind: LayerEntry['kind']; geometry: LayerEntry['geometry'] }): Item {
  const theme = o.archive ? `Archive — ${c.short}` : themeFor(o.title, o.tags, o.desc);
  return {
    src,
    entry: {
      id: o.id,
      source: c.name,
      provider: 'intel',
      title: `${o.title} (${c.short})`,
      description: o.desc || `${o.title} published by ${c.name}.`,
      theme,
      kind: o.kind,
      geometry: o.geometry,
      color: colorFor(o.id),
      sourceUrl: o.sourceUrl,
      updated: o.updated,
      tags: [c.short, ...(src.t === 'files' ? ['download-only'] : []), ...(o.archive ? ['superseded'] : []), ...o.tags.slice(0, 12)],
      ...(src.t === 'files' ? { featureCount: src.rows.length } : {}),
    },
  };
}

// Count + collect layers for a list of service URLs (deduplicated), politely.
async function expandServices(urls: string[], errors: string[]): Promise<Map<string, ArcLayer[]>> {
  const out = new Map<string, ArcLayer[]>();
  await mapLimit([...new Set(urls)], 4, async (url) => {
    try {
      const layers = await serviceLayers(url);
      await mapLimit(layers, 4, async (l) => {
        l.count = await layerCount(l.url);
      });
      out.set(url, layers);
    } catch (err) {
      errors.push(`${url}: ${(err as Error).message}`.slice(0, 200));
    }
  });
  return out;
}

async function buildHub(c: Council, errors: string[]): Promise<Item[]> {
  const feats: any[] = [];
  let next: string | undefined = `${c.hub}/api/search/v1/collections/dataset/items?limit=100`;
  for (let i = 0; next && i < 30; i++) {
    const j: any = await getJson(next, { timeoutMs: 60000 });
    feats.push(...(j.features ?? []));
    next = (j.links ?? []).find((l: any) => l.rel === 'next')?.href;
  }
  const svcUrl = (u: unknown) => (typeof u === 'string' && /\/(Feature|Map)Server(\/\d+)?\/?$/i.test(u) ? u.replace(/\/$/, '') : undefined);
  const services = await expandServices(feats.map((f) => svcUrl(f.properties.url)).filter(Boolean) as string[], errors);
  const items: Item[] = [];
  const used = new Set<string>();
  for (const f of feats) {
    const p = f.properties;
    const title: string = String(p.title ?? p.name ?? f.id).replace(/_/g, ' ').trim();
    const desc = stripHtml(p.snippet || p.description);
    const tags: string[] = (p.tags ?? []).filter((t: unknown) => typeof t === 'string');
    const archive = ARCHIVE.test(`${title} ${tags.join(' ')} ${p.snippet ?? ''}`);
    const updated = p.modified ? new Date(p.modified).toISOString() : undefined;
    let idBase = slugify(title, 48);
    if (used.has(idBase)) idBase = `${idBase}-${String(f.id).slice(0, 6)}`;
    used.add(idBase);
    const url = svcUrl(p.url);
    const layers = url ? services.get(url) : undefined;
    if (layers?.length) {
      for (const l of layers) {
        const lid = l.url.split('/').pop();
        items.push(arcItem(c, l, { title, desc, tags, sourceUrl: `${c.hub}/datasets/${f.id}_${lid}/about`, updated, idBase, multi: layers.length > 1, archive: archive || ARCHIVE.test(l.name) }));
      }
      continue;
    }
    const itemData = `https://www.arcgis.com/sharing/rest/content/items/${f.id}/data`;
    const sourceUrl = `${c.hub}/datasets/${f.id}/about`;
    const id = `intel:${c.key}-${idBase}`;
    if (p.type === 'CSV' && (p.size ?? 0) <= MAX_DL) {
      items.push(plainItem(c, { t: 'csv', url: itemData }, { id, title, desc, tags, sourceUrl, updated, archive, kind: 'table', geometry: 'none' }));
    } else if (p.type === 'GeoJson' && (p.size ?? 0) <= MAX_DL) {
      items.push(plainItem(c, { t: 'geojson', url: itemData }, { id, title, desc, tags, sourceUrl, updated, archive, kind: 'static-geo', geometry: 'mixed' }));
    } else if (p.type === 'KML' && (p.size ?? 0) <= MAX_DL) {
      items.push(plainItem(c, { t: 'kml', url: itemData }, { id, title, desc, tags, sourceUrl, updated, archive, kind: 'static-geo', geometry: 'mixed' }));
    } else {
      const rows = [
        { name: title, format: String(p.type ?? 'file'), url: p.url && !url ? String(p.url) : itemData, size: p.size ?? null },
        { name: 'Portal page', format: 'HTML', url: sourceUrl },
      ];
      items.push(plainItem(c, { t: 'files', rows }, { id, title, desc, tags: [...tags, String(p.type ?? '')], sourceUrl, updated, archive, kind: 'table', geometry: 'none' }));
    }
  }
  return items;
}

async function buildCkan(c: Council, errors: string[]): Promise<Item[]> {
  const j = await getJson(`https://data.gov.au/data/api/3/action/package_search?fq=organization:${c.ckanOrg}&rows=1000`, { timeoutMs: 90000 });
  const pkgs: any[] = j.result?.results ?? [];
  const fmt = (r: any) => String(r.format ?? '').toLowerCase();
  const arcUrls = pkgs.flatMap((p) => (p.resources ?? []).filter((r: any) => /geoservices|esri rest|arcgis/i.test(fmt(r)) && /FeatureServer\/\d+$/.test(r.url)).map((r: any) => r.url));
  const services = await expandServices(arcUrls, errors);
  const items: Item[] = [];
  const used = new Set<string>();
  for (const p of pkgs) {
    const res: any[] = p.resources ?? [];
    if (c.ckanSkipUrl && res.some((r) => c.ckanSkipUrl!.test(r.url ?? ''))) continue; // already covered by the council's hub
    const title = String(p.title ?? p.name).trim();
    const desc = stripHtml(p.notes);
    const tags: string[] = (p.tags ?? []).map((t: any) => t.display_name ?? t.name).filter(Boolean);
    const archive = ARCHIVE.test(`${title} ${tags.join(' ')}`);
    const updated = p.metadata_modified ? new Date(p.metadata_modified + 'Z').toISOString() : undefined;
    const sourceUrl = `https://data.gov.au/data/dataset/${p.name}`;
    let idBase = slugify(title, 48);
    if (used.has(idBase)) idBase = `${idBase}-${String(p.id).slice(0, 6)}`;
    used.add(idBase);
    const before = items.length;
    const okSize = (r: any) => !r.size || Number(r.size) <= MAX_DL;
    // 1) ArcGIS REST layers
    const arcs = res.filter((r) => /FeatureServer\/\d+$/.test(r.url ?? '') && services.get(r.url)?.length);
    for (const r of arcs) for (const l of services.get(r.url)!) items.push(arcItem(c, l, { title, desc, tags, sourceUrl, updated, idBase: arcs.length > 1 ? `${idBase}-${slugify(r.name ?? l.name, 20)}` : idBase, multi: false, archive }));
    // 2) GeoJSON downloads (not data.gov.au geoserver, which is offline), else KML/KMZ
    if (!arcs.length) {
      const seen = new Set<string>();
      const fileKey = (r: any) => `${String(r.url).split('/').pop()}|${r.size ?? ''}`;
      const uniq = (r: any) => !seen.has(fileKey(r)) && !!seen.add(fileKey(r));
      let geo = res.filter((r) => fmt(r) === 'geojson' && !/geoserver/.test(r.url) && okSize(r) && uniq(r));
      let t: 'geojson' | 'kml' = 'geojson';
      if (!geo.length) {
        geo = res.filter((r) => /^km[lz]$/.test(fmt(r)) && !/geoserver/.test(r.url) && okSize(r) && uniq(r));
        t = 'kml';
      }
      const clean = (x: unknown) => String(x ?? '').replace(/\.(zip|geojson|json|kml|kmz)$/gi, '').replace(/[_-]?(geojson|kml|kmz)(\.zip)?$/i, '').replace(/[_-]+/g, ' ').trim();
      geo.forEach((r, i) => {
        const multi = geo.length > 1;
        const rn = clean(r.name) || clean(decodeURIComponent(String(r.url).split('/').pop() ?? '')) || `part ${i + 1}`;
        items.push(
          plainItem(c, { t, url: r.url }, {
            id: `intel:${c.key}-${idBase}${multi ? `-${i + 1}` : ''}`,
            title: multi ? `${title}: ${rn}` : title,
            desc,
            tags,
            sourceUrl,
            updated,
            archive: archive || ARCHIVE.test(rn),
            kind: 'static-geo',
            geometry: 'mixed',
          }),
        );
      });
    }
    // 3) CSV tables (only if nothing spatial)
    if (items.length === before) {
      const csvs = res.filter((r) => fmt(r) === 'csv' && okSize(r) && !/\.(xlsx?|zip|pdf)(\?|$)/i.test(r.url));
      csvs.forEach((r, i) => {
        const multi = csvs.length > 1;
        const rn = String(r.name || r.url.split('/').pop()).trim();
        items.push(plainItem(c, { t: 'csv', url: r.url }, { id: `intel:${c.key}-${idBase}${multi ? `-${i + 1}` : ''}`, title: multi ? `${title}: ${rn}` : title, desc, tags, sourceUrl, updated, archive, kind: 'table', geometry: 'none' }));
      });
    }
    // 4) Everything else: list the downloadable files
    if (items.length === before) {
      const rows = res.map((r) => ({ name: String(r.name || r.url.split('/').pop()), format: String(r.format || ''), url: String(r.url), size: r.size ? Number(r.size) : null }));
      items.push(plainItem(c, { t: 'files', rows }, { id: `intel:${c.key}-${idBase}`, title, desc, tags, sourceUrl, updated, archive, kind: 'table', geometry: 'none' }));
    }
  }
  return items;
}

// Read just the header line of a remote CSV (first chunk of the body, then abort).
async function csvHeader(url: string): Promise<string[] | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, { headers: { 'user-agent': UA, range: 'bytes=0-8191' }, signal: ctl.signal, redirect: 'follow' });
    if (!res.ok || !res.body) return null;
    const reader = res.body.getReader();
    let text = '';
    while (text.length < 8192 && !/\r?\n/.test(text)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ctl.abort();
    const line = text.replace(/^\uFEFF/, '').split(/\r?\n/)[0];
    return line ? line.split(',').map((h) => h.trim().replace(/^"|"$/g, '')) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
const LAT = /^(lat|latitude|y_?coord|point_y|lat_?dd|gps_?lat)$/i;
const LON = /^(lon|lng|long|longitude|x_?coord|point_x|lon_?dd|long_?dd|gps_?lon|gps_?long)$/i;

// CSV tables that carry latitude/longitude columns become point layers (header sniffed with a ranged request).
async function promoteCsvPoints(items: Item[]) {
  const csvs = items.filter((it) => it.src.t === 'csv');
  await mapLimit(csvs, 4, async (it) => {
    const url = (it.src as { url: string }).url;
    const h = await csvHeader(url);
    const lat = h?.find((x) => LAT.test(x));
    const lon = h?.find((x) => LON.test(x));
    if (!lat || !lon) return;
    it.src = { t: 'csvgeo', url, lat, lon };
    it.entry.kind = 'static-geo';
    it.entry.geometry = 'point';
    it.entry.tags = [...(it.entry.tags ?? []), 'csv'];
  });
}

async function buildManifest(key: string): Promise<Manifest> {
  const c = COUNCILS.find((x) => x.key === key);
  if (!c) throw new Error(`unknown council ${key}`);
  const errors: string[] = [];
  const items: Item[] = [];
  if (c.hub) items.push(...(await buildHub(c, errors)));
  if (c.ckanOrg) {
    try {
      items.push(...(await buildCkan(c, errors)));
    } catch (err) {
      if (!items.length) throw err;
      errors.push(`ckan ${c.ckanOrg}: ${(err as Error).message}`);
    }
  }
  await promoteCsvPoints(items);
  // de-duplicate ids
  const seen = new Set<string>();
  for (const it of items) {
    let id = it.entry.id;
    for (let n = 2; seen.has(id); n++) id = `${it.entry.id}-${n}`;
    it.entry.id = id;
    seen.add(id);
  }
  return { built: new Date().toISOString(), council: c.name, items, errors };
}
registerLoader('council', buildManifest);

// ---- runtime: manifests → IntelLayers ------------------------------------------------------------
const tableMem = new TtlCache<Table>(5 * 60_000, 4);
const loadTable = (key: string) => tableMem.get(key, () => cachedJson<Table>(tableCache, key));

registerLoader('csv', async (url) => {
  const buf = await getBuffer(url, { maxBytes: MAX_DL });
  if (buf[0] === 0x50 && buf[1] === 0x4b) throw new Error('resource is a ZIP/XLSX file, not CSV — download it from the source page');
  return csvTable(buf);
});

function toLayer(it: Item): IntelLayer {
  const slug = it.entry.id.slice('intel:'.length);
  const e: LayerEntry = { ...it.entry };
  if (e.kind !== 'table') e.dataUrl = `/api/intel/geo/${slug}`;
  e.recordsUrl = `/api/intel/records/${slug}`;
  if (e.featureCount === undefined) e.featureCount = getCount(slug);
  const src = it.src;
  const layer: IntelLayer = { entry: e };
  switch (src.t) {
    case 'arc':
      layer.geo = (bbox) =>
        arcQuery(src.layer, bbox ? { bbox, cap: 5000, offsetDeg: (bbox[2] - bbox[0]) / 3000 } : { cap: 20000, offsetDeg: src.layer.geometry === 'point' ? undefined : 0.00001 });
      layer.records = (q) => arcRecords(src.layer, q);
      break;
    case 'geojson':
    case 'kml':
      layer.geo = async () => {
        const buf = await getBuffer(src.url, { maxBytes: MAX_DL });
        const title = it.entry.title.replace(/ \([^)]*\)$/, '');
        return src.t === 'kml' ? kmlFrom(buf, title) : geojsonFrom(buf, title);
      };
      break;
    case 'csvgeo':
      layer.geo = async () => {
        const t = await loadTable(`csv:${src.url}`);
        const title = it.entry.title.replace(/ \([^)]*\)$/, '');
        const features: Feature[] = [];
        t.rows.forEach((r, i) => {
          const lat = Number(r[src.lat]), lon = Number(r[src.lon]);
          if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat > -9 || lat < -45 || lon < 110 || lon > 155) return;
          features.push({ type: 'Feature', id: i, geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { title: pickTitle(r, undefined, title), ...r } });
        });
        return { type: 'FeatureCollection', features } satisfies FC;
      };
      layer.records = async (q) => {
        const t = await loadTable(`csv:${src.url}`);
        return pageRows(t.rows, q, t.fields);
      };
      break;
    case 'csv':
      layer.records = async (q) => {
        const t = await loadTable(`csv:${src.url}`);
        return pageRows(t.rows, q, t.fields);
      };
      break;
    case 'files':
      layer.records = async (q): Promise<RecordsResponse> => pageRows(src.rows as unknown as Props[], q, [
        { name: 'name', label: 'File' },
        { name: 'format', label: 'Format' },
        { name: 'url', label: 'Download URL', type: 'url' },
        { name: 'size', label: 'Size (bytes)', type: 'number' },
      ]);
      break;
  }
  return layer;
}

export interface CouncilStatus { key: string; name: string; layers: number; built?: string; errors: string[]; error?: string }
export const councilStatus = new Map<string, CouncilStatus>();

// Loads each council manifest (from disk if cached, else from the portal APIs), calling `onLayers` as each completes.
export async function loadCouncils(onLayers: (key: string, layers: IntelLayer[]) => void): Promise<void> {
  for (const c of COUNCILS) {
    try {
      const m = await cachedJson<Manifest>(metaCache, `council:${c.key}`);
      onLayers(c.key, m.items.map(toLayer));
      councilStatus.set(c.key, { key: c.key, name: c.name, layers: m.items.length, built: m.built, errors: m.errors.slice(0, 20) });
    } catch (err) {
      councilStatus.set(c.key, { key: c.key, name: c.name, layers: 0, errors: [], error: (err as Error).message });
    }
  }
}
