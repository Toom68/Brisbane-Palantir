// Optional pre-build for the 'intel' provider: builds council catalog manifests and warms the static layers into the
// intel DiskCaches (data/cache/intel-*), so a fresh server starts with a complete catalog. Nothing here is required —
// the server builds everything lazily from the upstream APIs.
//   npm run harvest:intel                 # councils + all static layers
//   npm run harvest:intel -- councils     # council manifests only
//   npm run harvest:intel -- osm-cafes qps-crime-divisions   # specific layers
import { warmIntel } from '../../server/src/providers/intel/index.ts';

const args = process.argv.slice(2);
const onlyCouncils = args.includes('councils');
const layers = onlyCouncils ? [] : args.length ? args : 'all';
const t0 = Date.now();
const r = await warmIntel({ councils: !args.length || onlyCouncils, layers });
console.log(`[intel] done: ${r.layers} catalog layers in ${Math.round((Date.now() - t0) / 1000)}s`);
// Let DiskCache flush its index (debounced 2 s) before exiting.
await new Promise((res) => setTimeout(res, 2500));
process.exit(0);
