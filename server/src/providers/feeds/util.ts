// Shared helpers for live feeds: GeoJSON types, cached upstream sources with status tracking, tiny XML/time helpers.
import type { LayerEntry } from '../../../../shared/types.ts';
import { TtlCache, fetchWithTimeout } from '../../lib/http.ts';

export type Geometry = { type: string; coordinates?: unknown; geometries?: Geometry[] } | null;
export type Props = Record<string, string | number | boolean | null | undefined>;
export interface Feature { type: 'Feature'; id?: string | number; geometry: Geometry; properties: Props }
export interface FeatureCollection { type: 'FeatureCollection'; features: Feature[]; updated: string; [k: string]: unknown }

export type BBox = [number, number, number, number]; // w,s,e,n
export const BRISBANE: BBox = [152.65, -27.8, 153.55, -27.0];
export const SEQ: BBox = [151.8, -28.4, 153.65, -26.0];

export const BROWSER_UA = 'Mozilla/5.0 (BrisbanePalantir/1.0)';
export const fetchText = async (url: string, init?: RequestInit & { timeoutMs?: number }) => (await fetchWithTimeout(url, init)).text();

// An upstream fetch cached for ttlSeconds, remembering last success time and last error (for /summary).
export class Source<T> {
  private cache: TtlCache<T>;
  updated?: string;
  error?: string;
  constructor(private ttlSeconds: number, private load: () => Promise<T>) {
    this.cache = new TtlCache<T>(ttlSeconds * 1000, 1);
  }
  get(): Promise<T> {
    return this.cache.get('v', async () => {
      try {
        const v = await this.load();
        this.updated = new Date().toISOString();
        this.error = undefined;
        return v;
      } catch (err) {
        this.error = err instanceof Error ? err.message : String(err);
        throw err;
      }
    });
  }
}

// A live layer: catalog metadata + a function producing features (usually derived from a shared Source).
export type FeedMeta = Omit<LayerEntry, 'id' | 'provider' | 'kind' | 'dataUrl'> & { refreshSeconds: number };
export interface Feed {
  slug: string; // /api/feeds/<slug>, layer id live:<slug>
  meta: FeedMeta;
  source: Source<unknown>;
  features: () => Promise<Feature[]>;
  extra?: () => Record<string, unknown>; // extra foreign members on the FeatureCollection / catalog entry
  catalogExtra?: () => Record<string, unknown>;
}

export const point = (lon: number, lat: number): Geometry => ({ type: 'Point', coordinates: [lon, lat] });
export const validLonLat = (lon: unknown, lat: unknown) =>
  typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) && !(lon === 0 && lat === 0);
export const inBox = (lon: number, lat: number, [w, s, e, n]: BBox) => lon >= w && lon <= e && lat >= s && lat <= n;

// True if any coordinate of the geometry lies inside bbox.
export function geomTouches(g: Geometry, box: BBox): boolean {
  if (!g) return false;
  if (g.type === 'GeometryCollection') return (g.geometries ?? []).some((x) => geomTouches(x, box));
  const walk = (c: unknown): boolean =>
    Array.isArray(c) && (typeof c[0] === 'number' ? inBox(c[0] as number, c[1] as number, box) : c.some(walk));
  return walk(g.coordinates);
}

// Remove non-standard members (e.g. "crs") from geometries, recursively.
export function cleanGeom(g: any): Geometry {
  if (!g) return null;
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: (g.geometries ?? []).map(cleanGeom) };
  return { type: g.type, coordinates: g.coordinates };
}

export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '' || v === '-') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/,\s*/g, ''));
  return Number.isFinite(n) ? n : null;
};
export const round = (v: number | null | undefined, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
export const isoFromMs = (ms: unknown) => (typeof ms === 'number' && ms > 0 ? new Date(ms).toISOString() : null);
export const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// Minimal XML helpers (feeds we parse are simple and well-formed).
export const decodeXml = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
export const xmlAttrs = (tag: string): Record<string, string> =>
  Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map((m) => [m[1], decodeXml(m[2])]));
export const xmlText = (block: string, tag: string) => {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? decodeXml(m[1]).trim() : undefined;
};
export const stripHtml = (s: string) => decodeXml(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

// Run async fn over items with limited concurrency; failures become undefined.
export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]).catch(() => undefined);
      }
    }),
  );
  return out;
}
