// CLI for the 'qld' provider's storage. The server does all of this by itself (API-first, daily refresh); this is for
// pre-warming or forcing a rebuild offline.
// Usage: npm run harvest:qld [-- --only=osm,abs,daa,dataqld,datagovau,qspatial] [-- --force] [-- --prefetch]
//   (default) rebuild the catalog into data/cache/qld-catalog (incremental via data/qld/cache memos; --force re-probes)
//   --prefetch  also fetch every static-geo layer into data/cache/qld-geo (bounded by the cache's byte budget)
import { cacheStatus } from '../../server/src/lib/diskcache.ts';
import { log } from '../../server/src/providers/qld/build/lib.ts';
import { catalogCache, geoCache, getCatalog, loadCatalog, setBuildOnly } from '../../server/src/providers/qld/store.ts';
import type { Stage } from '../../server/src/providers/qld/types.ts';

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',') as Stage[] | undefined;
await loadCatalog();
setBuildOnly(only);
await catalogCache.refresh('catalog');
const c = getCatalog();
const tally = (f: (l: (typeof c.layers)[number]) => string) => Object.fromEntries([...c.layers.reduce((m, l) => m.set(f(l), (m.get(f(l)) ?? 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1]));
log(`catalog: ${c.layers.length} layers`);
console.log('by kind', tally((l) => l.kind + (l.kind === 'table' && !l.recordsUrl ? ' (link-only)' : '')));
console.log('by stage', tally((l) => l._stage ?? '?'));
if (process.argv.includes('--prefetch')) {
  const statics = c.layers.filter((l) => l.kind === 'static-geo').map((l) => l.id.slice(4));
  let ok = 0;
  for (const [i, k] of statics.entries()) {
    await geoCache.getGz(k).then(() => ok++, (e) => log(`prefetch ${k} failed: ${String(e?.message ?? e).slice(0, 120)}`));
    if (i % 50 === 0) log(`prefetch ${i}/${statics.length}`);
  }
  log(`prefetched ${ok}/${statics.length}`);
}
console.log(cacheStatus().filter((s) => s.namespace.startsWith('qld')));
await new Promise((r) => setTimeout(r, 2500)); // let DiskCache flush its index
process.exit(0);
