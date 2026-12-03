// Optional pre-warm of the BCC caches (the server works without it: everything is fetched lazily from the APIs).
// Rebuilds the catalog (data/cache/bcc-catalog) and downloads every static-geo layer into data/cache/bcc-geo
// (skipping cached ones unless --force). Run while the server is stopped (both processes write the cache index).
// Flags: --force  --catalog-only  --only=<substring>  --concurrency=N
import { MIN_FREE_BYTES, freeBytes, pool, sleep } from '../../server/src/providers/bcc/common.ts';
import { TooBig, allItems, cacheReady, catalogCache, forceRefresh, geoCache, loadCatalog } from '../../server/src/providers/bcc/store.ts';

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const ONLY = args.find((a) => a.startsWith('--only='))?.slice(7);
const CONC = Number(args.find((a) => a.startsWith('--concurrency='))?.slice(14) ?? 2);
const t0 = Date.now();
const log = (s: string) => console.log(`[bcc ${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
const gb = (n: number) => `${(n / 1e9).toFixed(2)} GB`;

log(`free disk ${gb(freeBytes())}`);
await cacheReady(catalogCache);
if (FORCE || !catalogCache.has('manifest') || args.includes('--catalog-only')) await forceRefresh(catalogCache, 'manifest');
await loadCatalog();
log(`catalog: ${allItems().length} layers`);

const failures: Record<string, string> = {};
let fetched = 0, skipped = 0, demoted = 0, aborted = '';
if (!args.includes('--catalog-only')) {
  await cacheReady(geoCache);
  const todo = allItems().filter((i) => i.e.kind === 'static-geo' && (!ONLY || i.key.includes(ONLY)));
  log(`static-geo layers: ${todo.length}`);
  await pool(todo, CONC, async (it, i) => {
    if (aborted) return;
    if (!FORCE && geoCache.has(it.key)) return void skipped++;
    if (freeBytes() < MIN_FREE_BYTES) return void (aborted = `free disk ${gb(freeBytes())} < 1.2 GB`);
    try {
      await forceRefresh(geoCache, it.key);
      fetched++;
    } catch (err) {
      if (err instanceof TooBig) demoted++;
      else failures[it.key] = String((err as Error).message ?? err).slice(0, 200);
    }
    if (i % 25 === 0) log(`progress ${i}/${todo.length}: fetched ${fetched}, skipped ${skipped}, cache ${JSON.stringify(geoCache.status())}`);
  });
}
await sleep(3000); // let DiskCache flush its debounced index.json
console.log(JSON.stringify({ fetched, skipped, demoted, failures, aborted, caches: [catalogCache.status(), geoCache.status()], free: gb(freeBytes()) }, null, 2));
