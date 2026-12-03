// ArcGIS REST harvesting: QLD spatial services crawl + curated federal layers (ABS, Digital Atlas of Australia).
import type { GeometryKind } from '../../../../../shared/types.ts';
import { arcgisCount } from '../arcgis.ts';
import type { QldLayer, Upstream } from '../types.ts';
import { BRISBANE_BBOX, esriGeom, getJson, guessTheme, log, matchTheme, memo, minZoomFor, plain, pool, slugify, type StageResult } from './lib.ts';

export interface ArcSpec {
  slug: string;
  url: string; // layer url .../MapServer/<id>
  source: string;
  title?: string;
  theme?: string;
  description?: string;
  sourceUrl?: string;
  tags?: string[];
  mode?: 'auto' | 'remote';
  offsetDeg?: number; // generalisation tolerance for static polygon/line downloads
  meta?: ReturnType<typeof slim>; // slimmed layer JSON if already known
}

const STATIC_MAX: Record<string, number> = { point: 5000, line: 1500, polygon: 1500 };
const WEEK = 7 * 86400e3;
type Count = { n: number; edit?: number; at: number };
const counts = memo<Count | number>('arcgis-count');
const metas = memo<any>('arcgis-meta'); // fallback copies of layer metadata when a service is unreachable

// Layer metadata is re-read on every build (cheap, and carries editingInfo.lastEditDate); memo is only a fallback.
async function layerMeta(url: string) {
  try {
    const j = await getJson(`${url}?f=json`, { timeoutMs: 45000 }, 1);
    if (j.error) throw new Error(`${url}: ${j.error.message}`);
    const m = slim(j);
    await metas.get(url, async () => m, () => false);
    return m;
  } catch (err) {
    const old = metas.peek(url);
    if (old) return (await metas.get(url, async () => old)) as ReturnType<typeof slim>;
    throw err;
  }
}
export const slim = (j: any) => ({
  name: j.name,
  type: j.type,
  description: j.description,
  copyrightText: j.copyrightText,
  geometryType: j.geometryType,
  maxRecordCount: j.maxRecordCount,
  pagination: Boolean(j.advancedQueryCapabilities?.supportsPagination),
  lastEdit: j.editingInfo?.lastEditDate as number | undefined,
  fields: (j.fields ?? []).map((f: any) => ({ name: f.name, label: f.alias && f.alias.toLowerCase() !== String(f.name).toLowerCase() ? f.alias : undefined, type: String(f.type).replace('esriFieldType', '').toLowerCase() })),
});

// Brisbane-bbox feature count; re-counted only when the layer was edited (or weekly when it has no edit date).
async function brisbaneCount(url: string, edit?: number): Promise<number> {
  const fresh = (v: Count | number) => typeof v === 'number' || (edit ? v.edit === edit : Date.now() - v.at < WEEK);
  const v = await counts.get(
    url,
    async () => ({
      // Count can time out on huge layers (e.g. 1m LiDAR contours): treat those as dense remote layers.
      n: await arcgisCount(url, BRISBANE_BBOX).catch((e) => (/timeout|aborted/i.test(String(e?.message)) ? -1 : Promise.reject(e))),
      edit,
      at: Date.now(),
    }),
    fresh,
  );
  return typeof v === 'number' ? v : v.n;
}

export async function buildArcLayer(spec: ArcSpec): Promise<QldLayer | null> {
  const m = spec.meta ?? (await layerMeta(spec.url));
  const geom: GeometryKind = esriGeom(m.geometryType);
  if (geom === 'none') return null;
  const count = await brisbaneCount(spec.url, m.lastEdit);
  if (!count) return null;
  const up: Upstream = { type: 'arcgis', url: spec.url, geom, pageSize: Math.min(m.maxRecordCount || 1000, 2000), pagination: m.pagination, offsetDeg: spec.offsetDeg };
  const title = spec.title ?? m.name;
  const fields = m.fields.filter((f: any) => !/^(shape|objectid|fid|globalid)$|shape_|st_(area|length)|^shape\.|geometry/i.test(f.name) && f.type !== 'geometry');
  const base: QldLayer = {
    id: `qld:${spec.slug}`,
    provider: 'qld',
    source: spec.source,
    title,
    description: plain(spec.description ?? m.description) ?? `${title} (${spec.source}). Features intersecting Greater Brisbane.`,
    theme: spec.theme ?? guessTheme(`${title} ${spec.tags?.join(' ') ?? ''}`, 'Boundaries'),
    kind: 'remote-geo',
    geometry: geom,
    featureCount: count > 0 ? count : undefined,
    fields: fields.slice(0, 80),
    sourceUrl: spec.sourceUrl ?? spec.url,
    updated: m.lastEdit ? new Date(m.lastEdit).toISOString() : undefined,
    tags: spec.tags,
    _geo: up,
  };
  // Small layers are served whole (fetched lazily into the qld-geo DiskCache); big ones are bbox-proxied.
  if (spec.mode !== 'remote' && count > 0 && count <= STATIC_MAX[geom]) return { ...base, kind: 'static-geo', dataUrl: `/api/qld/geo/${spec.slug}` };
  return { ...base, minZoom: count > 0 ? minZoomFor(count) : 15, dataUrl: `/api/qld/bbox/${spec.slug}` };
}

export async function buildArcLayers(specs: ArcSpec[], label: string): Promise<StageResult> {
  const failures: string[] = [];
  let done = 0;
  const res = await pool(specs, 4, async (s) => {
    try {
      return await buildArcLayer(s);
    } catch (err) {
      failures.push(`${s.slug}: ${String((err as Error).message).slice(0, 200)}`);
      return null;
    } finally {
      if (++done % 50 === 0) log(`${label}: ${done}/${specs.length}`);
    }
  });
  counts.save();
  metas.save();
  return { layers: res.filter((l): l is QldLayer => Boolean(l)), failures };
}

// ---------- Queensland Government spatial services crawl ----------
const QSPATIAL = 'https://spatial-gis.information.qld.gov.au/arcgis/rest/services';
const SKIP_FOLDERS = /^(AbandonedMinesApp|ApiaryApp|BiomapsApp|EncompassApps|Imagery|InteropTest|Test|MinesGlobe|StoryMaps|QTopo|SpatialInformationAccess|TurtleTelemetry|VegTool|QMoorings|SpinBls)$/;
const SKIP_SERVICES = /test|timeaware|_gen\b|print|locator|geocod|QldBase|QldImagery|QldMap_|QSCF_/i;
const SKIP_LAYERS = /deprecat|water ?mark|\blabels?\b|key map|map index|^map_index|mapindex/i;
const FOLDER_THEME: Record<string, string> = {
  Boundaries: 'Boundaries', Society: 'Community and Safety', Transportation: 'Transport', PlanningCadastre: 'Property and Planning',
  Environment: 'Environment', Biota: 'Environment', VegView: 'Environment', VegEDS: 'Environment', WetlandMaps: 'Environment', RegrowthBenefits: 'Environment',
  EventsIncidents: 'Hazards', FloodCheck: 'Hazards', Historic_Flood_Lines: 'Hazards', InlandWaters: 'Water and Marine', Oceans: 'Water and Marine', WaterInfoViewer: 'Water and Marine', QWise: 'Water and Marine', RiversApp: 'Water and Marine',
  Location: 'Boundaries', Basemaps: 'Property and Planning', Structure: 'Infrastructure', Utilities: 'Infrastructure', UtilitiesCommunication: 'Infrastructure', Economy: 'Economy',
  GeoscientificInformation: 'Geoscience', CriticalMinerals: 'Geoscience', CSG: 'Geoscience', GDMP: 'Geoscience', SRMS: 'Geoscience', Farming: 'Economy', AgLands: 'Economy',
  IrrigatedCropSuitability: 'Economy', RuralPropertySales: 'Property and Planning', StateManagedLand: 'Property and Planning', Elevation: 'Environment', StateOfTheEnvironment: 'Environment',
};

export async function crawlQldSpatial(): Promise<ArcSpec[]> {
  const root = await getJson(`${QSPATIAL}?f=json`);
  const folders: string[] = root.folders.filter((f: string) => !SKIP_FOLDERS.test(f));
  const svcLists = await pool(folders, 4, async (f) => (await getJson(`${QSPATIAL}/${f}?f=json`)).services as { name: string; type: string }[]);
  const services = svcLists.flat().filter((s): s is { name: string; type: string } => Boolean(s) && /MapServer|FeatureServer/.test(s!.type) && !SKIP_SERVICES.test(s!.name));
  const hasMap = new Set(services.filter((s) => s.type === 'MapServer').map((s) => s.name));
  const chosen = services.filter((s) => s.type === 'MapServer' || !hasMap.has(s.name));
  // Framework/aggregate services last so dedupe keeps the thematic originals
  const AGG = /Framework|EnvironmentallySensitiveAreas|MattersOfStateEnvironmentalSignificance/;
  chosen.sort((a, b) => Number(AGG.test(a.name)) - Number(AGG.test(b.name)));
  const layerLists = await pool(chosen, 4, async (s) => {
    const key = `${QSPATIAL}/${s.name}/${s.type}/layers`;
    try {
      const j = await getJson(`${key}?f=json`, { timeoutMs: 90000 }, 1);
      const ls = (j.layers ?? []).filter((l: any) => l.type === 'Feature Layer' && l.geometryType).map((l: any) => ({ id: l.id, ...slim(l) }));
      return metas.get(key, async () => ls, () => false);
    } catch (err) {
      if (metas.peek(key)) return metas.get(key, async () => metas.peek(key));
      throw err;
    }
  });
  metas.save();
  const specs: ArcSpec[] = [];
  const slugs = new Set<string>();
  chosen.forEach((s, i) => {
    const [folder, svc] = s.name.split('/');
    for (const l of (layerLists[i] ?? []) as any[]) {
      if (SKIP_LAYERS.test(l.name)) continue;
      let slug = slugify(`${svc}-${l.name}`, 80);
      if (slugs.has(slug)) slug = `${slug}-${l.id}`;
      slugs.add(slug);
      const svcWords = svc.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
      specs.push({
        slug,
        url: `${QSPATIAL}/${s.name}/${s.type}/${l.id}`,
        source: 'Queensland Government',
        theme: matchTheme(l.name) ?? matchTheme(svcWords) ?? FOLDER_THEME[folder] ?? 'Boundaries',
        tags: ['qspatial', folder, svcWords],
        meta: l,
      });
    }
  });
  log(`qspatial: ${folders.length} folders, ${chosen.length} services, ${specs.length} candidate layers`);
  return specs;
}

// Drop layers duplicated across aggregate services: same geometry + Brisbane feature count and
// the same normalised title, description or field schema.
export function dedupe(layers: QldLayer[]): QldLayer[] {
  const seen = new Set<string>();
  return layers.filter((l) => {
    const base = `${l.geometry}|${l.featureCount}`;
    const keys = [
      `t|${base}|${l.title.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      (l.description?.length ?? 0) > 40 ? `d|${base}|${l.description!.slice(0, 160)}` : '',
      (l.fields?.length ?? 0) >= 3 ? `f|${base}|${l.fields!.map((f) => f.name.toLowerCase()).sort().join(',')}` : '',
    ].filter(Boolean);
    if (keys.some((k) => seen.has(k))) return false;
    keys.forEach((k) => seen.add(k));
    return true;
  });
}
