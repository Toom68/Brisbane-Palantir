// Bundles the API server and the GTFS builder into standalone ESM files runnable with plain `node`
// (no tsx, no node_modules). Output: desktop/resources/server/{server.mjs,gtfs-build.mjs}
import { build } from 'esbuild';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const outdir = path.join(root, 'desktop/resources/server');
rmSync(outdir, { recursive: true, force: true });

await build({
  absWorkingDir: root,
  entryPoints: { server: 'server/src/index.ts', 'gtfs-build': 'scripts/gtfs/build.ts' },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: true,
  legalComments: 'external',
  logLevel: 'info',
  // CommonJS dependencies (fastify ecosystem, protobufjs) call require() at runtime.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
