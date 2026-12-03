// "feeds" provider: real-time situational-awareness layers (traffic, aviation, weather, hazards, environment, utilities).
// Every feed is a LayerEntry `live:<slug>` served as GeoJSON from /api/feeds/<slug>; upstreams are polled lazily via TTL caches.
import type { FastifyInstance } from 'fastify';
import type { FieldInfo, LayerEntry, RecordsResponse } from '../../../../shared/types.ts';
import type { Provider } from '../../lib/provider.ts';
import type { Feature, FeatureCollection, Feed } from './util.ts';
import { qldTrafficFeeds } from './qldtraffic.ts';
import { aircraftFeeds } from './aircraft.ts';
import { weatherFeeds } from './weather.ts';
import { hazardFeeds } from './hazards.ts';
import { environmentFeeds } from './environment.ts';
import { serviceFeeds } from './services.ts';

const FEEDS: Feed[] = [...qldTrafficFeeds, ...aircraftFeeds, ...weatherFeeds, ...hazardFeeds, ...environmentFeeds, ...serviceFeeds];
const BY_SLUG = new Map(FEEDS.map((f) => [f.slug, f]));

interface Status { count?: number; error?: string; last?: Feature[] }
const status = new Map<string, Status>(FEEDS.map((f) => [f.slug, {}]));

async function load(feed: Feed): Promise<{ features: Feature[]; error?: string }> {
  const st = status.get(feed.slug)!;
  try {
    const features = await feed.features();
    st.last = features;
    st.count = features.length;
    st.error = undefined;
    return { features, error: feed.source.error }; // source may be serving stale data after a failed refresh
  } catch (err) {
    st.error = err instanceof Error ? err.message : String(err);
    return { features: st.last ?? [], error: st.error };
  }
}

const updatedOf = (f: Feed) => f.source.updated;
const errorOf = (f: Feed) => status.get(f.slug)?.error ?? f.source.error;

async function collection(feed: Feed): Promise<FeatureCollection> {
  const { features, error } = await load(feed);
  return {
    type: 'FeatureCollection',
    features,
    updated: updatedOf(feed) ?? new Date().toISOString(),
    ...(error ? { error } : {}),
    ...(feed.extra?.() ?? {}),
  };
}

function fieldsOf(features: Feature[]): FieldInfo[] {
  const seen = new Map<string, string>();
  for (const f of features.slice(0, 200))
    for (const [k, v] of Object.entries(f.properties)) if (v != null && !seen.has(k)) seen.set(k, typeof v);
  return [...seen].map(([name, type]) => ({ name, type }));
}

const entry = (f: Feed): LayerEntry => ({
  id: `live:${f.slug}`,
  provider: 'feeds',
  kind: 'live',
  dataUrl: `/api/feeds/${f.slug}`,
  ...(f.slug === 'radar' ? {} : { recordsUrl: `/api/feeds/${f.slug}/records` }),
  ...f.meta,
  featureCount: status.get(f.slug)?.count,
  updated: updatedOf(f),
  ...(f.catalogExtra?.() ?? {}),
});

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms).unref())]);

export const feedsProvider: Provider = {
  name: 'feeds',

  async init() {
    // Warm caches once so the catalog has counts; failures are recorded per feed, never thrown.
    await Promise.allSettled(FEEDS.map((f) => load(f)));
  },

  catalog: () => FEEDS.map(entry),

  routes(app: FastifyInstance) {
    app.get('/api/feeds', async () => FEEDS.map(entry));

    app.get('/api/feeds/summary', async () => {
      // Trigger (cached) refreshes but don't let one slow upstream block the ticker.
      await withTimeout(Promise.allSettled(FEEDS.map((f) => load(f))), 8000);
      return {
        feeds: FEEDS.map((f) => {
          const error = errorOf(f);
          return {
            id: `live:${f.slug}`,
            title: f.meta.title,
            theme: f.meta.theme,
            count: status.get(f.slug)?.count ?? 0,
            updated: updatedOf(f) ?? null,
            ok: !error && !!updatedOf(f),
            ...(error ? { error } : {}),
          };
        }),
      };
    });

    app.get<{ Params: { feed: string } }>('/api/feeds/:feed', async (req, reply) => {
      const feed = BY_SLUG.get(req.params.feed);
      if (!feed) return reply.code(404).send({ error: `unknown feed ${req.params.feed}` });
      reply.header('cache-control', `public, max-age=${Math.min(10, feed.meta.refreshSeconds)}`);
      return collection(feed);
    });

    app.get<{ Params: { feed: string }; Querystring: { limit?: string; offset?: string; q?: string } }>(
      '/api/feeds/:feed/records',
      async (req, reply): Promise<RecordsResponse | void> => {
        const feed = BY_SLUG.get(req.params.feed);
        if (!feed) return reply.code(404).send({ error: `unknown feed ${req.params.feed}` });
        const { features } = await load(feed);
        const q = req.query.q?.toLowerCase();
        const rows = features
          .map((f) => f.properties)
          .filter((p) => !q || Object.values(p).some((v) => v != null && String(v).toLowerCase().includes(q)));
        const offset = Math.max(0, Number(req.query.offset) || 0);
        const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 100));
        return { total: rows.length, fields: fieldsOf(features), rows: rows.slice(offset, offset + limit) };
      },
    );
  },
};
