// QLD catalog builder. Runs in the server background (daily via the qld-catalog DiskCache) or from scripts/qld/harvest.ts.
// Fast sources first (OSM: no network; ABS/Digital Atlas: ~80 calls), then CKAN (incremental by metadata_modified)
// and the QLD spatial-services crawl (incremental by layer lastEditDate). A failed stage keeps its previous layers.
import type { QldCatalog, QldLayer, Stage } from '../types.ts';
import { buildArcLayers, crawlQldSpatial, dedupe } from './arcgis.ts';
import { harvestDataGovAu, harvestDataQld } from './ckan.ts';
import { finishMemos, log, type Publish, type StageResult } from './lib.ts';
import { osmLayers } from './osm.ts';
import { absSpecs, daaSpecs } from './sources.ts';

const ORDER: Stage[] = ['osm', 'abs', 'daa', 'dataqld', 'datagovau', 'qspatial'];
// Merge priority: CKAN packages win over crawl duplicates of the same ArcGIS layer.
const MERGE_ORDER: Stage[] = ['dataqld', 'datagovau', 'abs', 'daa', 'osm', 'qspatial'];

// Stage of a layer from a legacy (v1) catalog that predates the _stage field.
export const stageOf = (l: QldLayer): Stage =>
  l._stage ??
  (/^qld:osm-/.test(l.id) ? 'osm' : /^qld:abs-/.test(l.id) ? 'abs' : /^qld:daa-/.test(l.id) ? 'daa' : /^qld:dgov-/.test(l.id) ? 'datagovau' : l.tags?.[0] === 'qspatial' ? 'qspatial' : 'dataqld');

export function merge(stages: Partial<Record<Stage, QldLayer[]>>): QldLayer[] {
  const byId = new Map<string, QldLayer>();
  const ups = new Set<string>();
  const qldTitles = new Set<string>();
  for (const name of MERGE_ORDER)
    for (const src of stages[name] ?? []) {
      if (byId.has(src.id)) continue;
      const l: QldLayer = structuredClone({ ...src, _stage: name });
      const nt = l.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (name === 'datagovau' && qldTitles.has(nt)) continue; // data.gov.au mirror of a data.qld package
      if (name === 'dataqld') qldTitles.add(nt);
      const up = l._geo?.type === 'arcgis' ? l._geo.url : undefined; // crawl layers already exposed via a package are skipped
      if (name === 'qspatial' && up && ups.has(up)) continue;
      if (up) ups.add(up);
      for (const f of l.fields ?? []) if (f.label && f.label.toLowerCase().replace(/[^a-z0-9]/g, '') === f.name.toLowerCase().replace(/[^a-z0-9]/g, '')) delete f.label;
      if (l.tags && !l.tags.length) delete l.tags;
      byId.set(l.id, l);
    }
  const layers = [...byId.values()];
  const titleCount = new Map<string, number>();
  for (const l of layers) titleCount.set(l.title.toLowerCase(), (titleCount.get(l.title.toLowerCase()) ?? 0) + 1);
  for (const l of layers)
    if (titleCount.get(l.title.toLowerCase())! > 1) {
      const extra = l.tags?.[0] === 'qspatial' ? l.tags[2] : l.source;
      if (extra && !l.title.includes(extra)) l.title = `${l.title} (${extra})`;
    }
  return layers.sort((a, b) => a.theme.localeCompare(b.theme) || a.title.localeCompare(b.title));
}

export async function buildCatalog(prev: QldLayer[], opts: { publish?: (c: QldCatalog) => void; only?: Stage[] } = {}): Promise<QldCatalog> {
  const prevBy = new Map(prev.map((l) => [l.id, l]));
  const prevStage: Partial<Record<Stage, QldLayer[]>> = {};
  for (const l of prev) (prevStage[stageOf(l)] ??= []).push(l);
  const out: Partial<Record<Stage, QldLayer[]>> = {};
  let clean = true;
  const firstBuild = prev.length === 0;
  const progress = () => firstBuild && opts.publish?.({ version: 2, generated: new Date().toISOString(), complete: false, layers: merge(out) });
  const partial: Publish = (layers) => {
    if (!firstBuild) return;
    out.dataqld = layers;
    progress();
  };

  const run: Record<Stage, () => Promise<StageResult>> = {
    osm: async () => ({ layers: osmLayers(prevBy), failures: [] }),
    abs: async () => buildArcLayers(await absSpecs(), 'abs'),
    daa: async () => buildArcLayers(await daaSpecs(), 'daa'),
    dataqld: () => harvestDataQld(prevStage.qspatial ?? [], partial),
    datagovau: harvestDataGovAu,
    qspatial: async () => {
      const r = await buildArcLayers(await crawlQldSpatial(), 'qspatial');
      return { ...r, layers: dedupe(r.layers) };
    },
  };

  for (const stage of ORDER) {
    const old = prevStage[stage] ?? [];
    if (opts.only && !opts.only.includes(stage)) {
      out[stage] = old;
      continue;
    }
    const t0 = Date.now();
    try {
      const r = await run[stage]();
      const layers: QldLayer[] = r.layers.map((l) => ({ ...l, _stage: stage }));
      // individual failures (timeouts etc.) keep their previous version
      const ids = new Set(layers.map((l) => l.id));
      for (const f of r.failures) {
        const p = prevBy.get(`qld:${f.split(':')[0]}`);
        if (p && p._geo?.type !== 'file' && !ids.has(p.id)) layers.push(p), ids.add(p.id);
      }
      if (old.length > 20 && layers.length < old.length * 0.5) throw new Error(`only ${layers.length} layers (previously ${old.length})`);
      out[stage] = layers;
      if (r.failures.length) clean = false;
      log(`stage ${stage}: ${layers.length} layers, ${r.failures.length} failures (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    } catch (err) {
      clean = false;
      out[stage] = old;
      log(`stage ${stage} FAILED (keeping ${old.length} previous layers): ${(err as Error).message}`);
    }
    progress();
  }
  finishMemos(clean && !opts.only);
  const layers = merge(out);
  if (!layers.length) throw new Error('qld catalog build produced no layers');
  return { version: 2, generated: new Date().toISOString(), complete: true, layers };
}
