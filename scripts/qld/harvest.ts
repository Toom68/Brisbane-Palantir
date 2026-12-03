// Harvester for the 'qld' provider: Queensland Government, federal (ABS, Digital Atlas, data.gov.au) and OSM layers for Brisbane.
// Usage: npm run harvest:qld [-- --force] [-- --only=qspatial,abs,daa,dataqld,datagovau,osm]
// Writes data/qld/stages/<stage>.json (resumable per stage), data/qld/geo/*.geojson.gz and data/qld/catalog.json.
import fs from 'node:fs';
import path from 'node:path';
import type { QldCatalog, QldLayer } from '../../server/src/providers/qld/types.ts';
import { buildArcLayers, crawlQldSpatial, dedupe } from './arcgis.ts';
import { harvestDataGovAu, harvestDataQld } from './ckan.ts';
import { checkDisk, dirBytes, log, OUT, readJson, writeJson, type StageResult } from './lib.ts';
import { harvestOsm } from './osm.ts';
import { absSpecs, daaSpecs } from './sources.ts';

const STAGES: Record<string, () => Promise<StageResult>> = {
  qspatial: async () => {
    const r = await buildArcLayers(await crawlQldSpatial(), 'qspatial');
    return { ...r, layers: dedupe(r.layers) };
  },
  abs: async () => buildArcLayers(await absSpecs(), 'abs'),
  daa: async () => buildArcLayers(await daaSpecs(), 'daa'),
  dataqld: harvestDataQld,
  datagovau: harvestDataGovAu,
  osm: harvestOsm,
};
// Order matters for merging: CKAN packages win over crawl duplicates of the same ArcGIS layer.
const MERGE_ORDER = ['dataqld', 'datagovau', 'abs', 'daa', 'osm', 'qspatial'];

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const skipRun = process.argv.includes('--merge-only');

fs.mkdirSync(OUT, { recursive: true });
checkDisk();
for (const name of Object.keys(STAGES)) {
  if (skipRun || (only && !only.includes(name))) continue;
  const t0 = Date.now();
  log(`stage ${name} ...`);
  try {
    const r = await STAGES[name]();
    writeJson(`stages/${name}.json`, { generated: new Date().toISOString(), ...r });
    log(`stage ${name}: ${r.layers.length} layers, ${r.failures.length} failures (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  } catch (err) {
    log(`stage ${name} FAILED: ${(err as Error).message}`);
    if (/ABORT/.test((err as Error).message)) break;
  }
}

// ---- merge ----
const byId = new Map<string, QldLayer>();
const arcUrls = new Set<string>();
const qldTitles = new Set<string>();
for (const name of MERGE_ORDER) {
  const st = readJson<{ layers: QldLayer[] } | null>(`stages/${name}.json`, null);
  if (!st) continue;
  for (const l of st.layers) {
    if (byId.has(l.id)) continue;
    const nt = l.title.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (name === 'datagovau' && qldTitles.has(nt)) continue; // data.gov.au mirror of a data.qld package
    if (name === 'dataqld') qldTitles.add(nt);
    // upstream identity: an ArcGIS layer url or a static file; crawl layers already exposed via a package are skipped
    const up = l._geo?.type === 'arcgis' ? l._geo.url : l._geo?.type === 'file' ? l._geo.file : undefined;
    if (name === 'qspatial' && ((up && arcUrls.has(up)) || (l.sourceUrl && arcUrls.has(l.sourceUrl)))) continue;
    if (up) arcUrls.add(up);
    byId.set(l.id, l);
  }
}
// static layers whose file vanished are dropped
const layers = [...byId.values()].filter((l) => l._geo?.type !== 'file' || (l.featureCount !== 0 && fs.existsSync(path.join(OUT, l._geo.file))));
// tidy: drop field labels that only differ by case, empty tags
for (const l of layers) {
  for (const f of l.fields ?? []) if (f.label && f.label.toLowerCase().replace(/[^a-z0-9]/g, '') === f.name.toLowerCase().replace(/[^a-z0-9]/g, '')) delete f.label;
  if (l.tags && !l.tags.length) delete l.tags;
}
// disambiguate duplicate titles
const titleCount = new Map<string, number>();
for (const l of layers) titleCount.set(l.title.toLowerCase(), (titleCount.get(l.title.toLowerCase()) ?? 0) + 1);
for (const l of layers)
  if (titleCount.get(l.title.toLowerCase())! > 1) {
    const extra = l.tags?.[0] === 'qspatial' ? l.tags[2] : l.source;
    if (extra && !l.title.includes(extra)) l.title = `${l.title} (${extra})`;
  }
layers.sort((a, b) => a.theme.localeCompare(b.theme) || a.title.localeCompare(b.title));
const cat: QldCatalog = { generated: new Date().toISOString(), layers };
writeJson('catalog.json', cat);

// prune geo files no stage references any more (deduped / dropped layers from earlier runs)
const referenced = new Set<string>();
for (const name of MERGE_ORDER)
  for (const l of readJson<{ layers: QldLayer[] }>(`stages/${name}.json`, { layers: [] }).layers) if (l._geo?.type === 'file') referenced.add(path.basename(l._geo.file));
let pruned = 0;
for (const f of fs.existsSync(path.join(OUT, 'geo')) ? fs.readdirSync(path.join(OUT, 'geo')) : [])
  if (!referenced.has(f)) fs.rmSync(path.join(OUT, 'geo', f)), pruned++;
if (pruned) log(`pruned ${pruned} unreferenced geo files`);

const tally = (f: (l: QldLayer) => string) => Object.fromEntries([...layers.reduce((m, l) => m.set(f(l), (m.get(f(l)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]));
log(`catalog: ${layers.length} layers`);
console.log('by kind', tally((l) => l.kind + (l.kind === 'table' && !l.recordsUrl ? ' (link-only)' : '')));
console.log('by theme', tally((l) => l.theme));
console.log('by source', tally((l) => l.source.replace(/ \(.*/, '')));
console.log(`data/qld size: ${(dirBytes(OUT) / 1e6).toFixed(1)} MB`);
