// Isolated QLD provider server for smoke tests (e.g. DATA_DIR=/tmp/x PORT=8804 npx tsx scripts/qld/serve.ts): qld provider + cache routes only.
import Fastify from 'fastify';
import compress from '@fastify/compress';
import { cacheStatus, refreshAllCaches } from '../../server/src/lib/diskcache.ts';
import { qldProvider } from '../../server/src/providers/qld/index.ts';
const app = Fastify();
await app.register(compress, { global: true, threshold: 1024 });
app.get('/api/catalog', async () => qldProvider.catalog());
app.get('/api/cache/status', async () => cacheStatus());
app.post('/api/cache/refresh', async () => refreshAllCaches());
await app.register(async (s) => qldProvider.routes(s));
await app.listen({ port: Number(process.env.PORT ?? 8804), host: '127.0.0.1' });
qldProvider.init?.().catch((e) => console.error('init failed', e));
