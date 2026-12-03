import Fastify from 'fastify';
import cors from '@fastify/cors';
import compress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import type { LayerEntry } from '../../shared/types.ts';
import type { Provider } from './lib/provider.ts';
import { ROOT } from './lib/paths.ts';
import { cacheStatus, refreshAllCaches, startDailyRefresh } from './lib/diskcache.ts';
import { bccProvider } from './providers/bcc/index.ts';
import { transitProvider } from './providers/transit/index.ts';
import { feedsProvider } from './providers/feeds/index.ts';
import { qldProvider } from './providers/qld/index.ts';
import { intelProvider } from './providers/intel/index.ts';
import { fusionProvider } from './providers/fusion/index.ts';

const providers: Provider[] = [transitProvider, feedsProvider, bccProvider, qldProvider, intelProvider, fusionProvider];
const PORT = Number(process.env.PORT ?? 8787);

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });
await app.register(cors, { origin: true });
await app.register(compress, { global: true, threshold: 1024 });

app.get('/api/health', async () => ({ ok: true, providers: providers.map((p) => p.name) }));

app.get('/api/cache/status', async () => cacheStatus());
app.post('/api/cache/refresh', async () => refreshAllCaches());

app.get('/api/catalog', async () => {
  const lists = await Promise.all(
    providers.map(async (p) => {
      try {
        return await p.catalog();
      } catch (err) {
        app.log.error({ err, provider: p.name }, 'catalog failed');
        return [] as LayerEntry[];
      }
    }),
  );
  return lists.flat();
});

for (const p of providers) await app.register(async (scope) => p.routes(scope));

const webDist = path.join(ROOT, 'web/dist');
if (fs.existsSync(webDist)) {
  await app.register(fastifyStatic, { root: webDist, wildcard: true });
  app.setNotFoundHandler((req, reply) =>
    req.url.startsWith('/api/') || req.url.startsWith('/assets/') ? reply.code(404).send({ error: 'not found' }) : reply.sendFile('index.html'),
  );
}

await app.listen({ port: PORT, host: '0.0.0.0' });
startDailyRefresh((msg) => app.log.info(msg));

// Init providers in the background so the server is reachable immediately.
for (const p of providers) {
  p.init?.().catch((err) => app.log.error({ err, provider: p.name }, 'provider init failed'));
}
