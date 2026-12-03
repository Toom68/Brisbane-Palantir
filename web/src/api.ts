import type { FeatureCollection, LineString, Point } from 'geojson';
import type { RecordsResponse } from '../../shared/types.ts';
import type {
  AreaReport,
  CatalogEntry,
  Dossier,
  EntityRef,
  EntityType,
  IntelEvent,
  SitRep,
  DeparturesResponse,
  FeedStatus,
  RouteInfo,
  StopProps,
  TransitAlert,
  TransitStats,
  VehicleCollection,
  VehicleDetail,
} from './types.ts';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function getJson<T>(url: string, signal?: AbortSignal, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { signal, ...init, headers: { accept: 'application/json', ...(init?.headers ?? {}) } });
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body && typeof body.error === 'string') msg = `${res.status}: ${body.error}`;
      else if (body && typeof body.message === 'string') msg = `${res.status}: ${body.message}`;
    } catch {
      /* ignore */
    }
    throw new HttpError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

export function withParams(url: string, params: Record<string, string | number | undefined | null>): string {
  const u = new URL(url, location.origin);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, String(v));
  // keep same-origin URLs relative so the dev proxy is used
  return u.origin === location.origin ? u.pathname + u.search : u.toString();
}

const enc = encodeURIComponent;

export const api = {
  catalog: (s?: AbortSignal) => getJson<CatalogEntry[]>('/api/catalog', s),
  records: (url: string, p: { limit: number; offset: number; q?: string }, s?: AbortSignal) =>
    getJson<RecordsResponse>(withParams(url, p), s),
  vehicles: (s?: AbortSignal) => getJson<VehicleCollection>('/api/transit/vehicles', s),
  vehicle: (id: string, s?: AbortSignal) => getJson<VehicleDetail>(`/api/transit/vehicles/${enc(id)}`, s),
  routes: (s?: AbortSignal) => getJson<RouteInfo[]>('/api/transit/routes', s),
  routeShape: (id: string, s?: AbortSignal) =>
    getJson<FeatureCollection<LineString>>(`/api/transit/routes/${enc(id)}/shape`, s),
  stops: (s?: AbortSignal) => getJson<FeatureCollection<Point, StopProps>>('/api/transit/stops', s),
  departures: (stopId: string, s?: AbortSignal) =>
    getJson<DeparturesResponse>(`/api/transit/stops/${enc(stopId)}/departures`, s),
  alerts: (s?: AbortSignal) => getJson<TransitAlert[]>('/api/transit/alerts', s),
  stats: (s?: AbortSignal) => getJson<TransitStats>('/api/transit/stats', s),
  feeds: (s?: AbortSignal) => getJson<{ feeds: FeedStatus[] }>('/api/feeds/summary', s),
};

// ---------------- Fusion / ontology ----------------

export type FusionStatus = 'unknown' | 'live' | 'mock' | 'down';
let fusionStatus: FusionStatus = 'unknown';
const fusionListeners = new Set<(s: FusionStatus) => void>();
export const getFusionStatus = () => fusionStatus;
export function onFusionStatus(fn: (s: FusionStatus) => void) {
  fusionListeners.add(fn);
  return () => fusionListeners.delete(fn);
}
function setFusionStatus(s: FusionStatus) {
  if (s === fusionStatus) return;
  fusionStatus = s;
  for (const l of fusionListeners) l(s);
}

const MOCK_ALLOWED = import.meta.env.DEV && !new URLSearchParams(location.search).has('nomock');

/**
 * Calls a fusion endpoint. In DEV only, when the fusion provider is not deployed yet (404 on the route / network error),
 * falls back to a client-side mock assembled from the other live endpoints. Production builds never use the mock.
 */
async function fusion<T>(real: () => Promise<T>, mock: (m: typeof import('./dev/fusionMock.ts')) => Promise<T>, probe = false): Promise<T> {
  if (MOCK_ALLOWED && fusionStatus === 'mock' && !probe) return mock(await import('./dev/fusionMock.ts'));
  try {
    const r = await real();
    if (probe) setFusionStatus('live');
    return r;
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw e;
    // "endpoint not deployed": network failure, or 404/5xx while fusion hasn't been seen live.
    const notDeployed = !(e instanceof HttpError) || e.status === 404 || e.status >= 500;
    if (MOCK_ALLOWED && notDeployed && fusionStatus !== 'live') {
      setFusionStatus('mock');
      return mock(await import('./dev/fusionMock.ts'));
    }
    if (probe) setFusionStatus('down');
    throw e;
  }
}

export type SearchResult = EntityRef & { score?: number };

export const fusionApi = {
  /** Polled; doubles as the fusion liveness probe. */
  events: (p: { since?: number; limit?: number; category?: string }, s?: AbortSignal) =>
    fusion(
      () => getJson<{ events: IntelEvent[]; generated: number }>(withParams('/api/fusion/events', p), s),
      (m) => m.events(p),
      true,
    ),
  brief: (s?: AbortSignal) => fusion(() => getJson<SitRep>('/api/fusion/brief', s), (m) => m.brief()),
  search: (q: string, limit = 30, s?: AbortSignal) =>
    fusion(() => getJson<{ results: SearchResult[] }>(withParams('/api/fusion/search', { q, limit }), s), (m) => m.search(q, limit)),
  /** `at` (lon,lat) helps the server resolve map features in large layers. */
  entity: (type: EntityType, id: string, at?: [number, number] | null, s?: AbortSignal) =>
    fusion(
      () =>
        getJson<Dossier>(
          withParams(`/api/fusion/entity/${enc(type)}/${enc(id)}`, at && type === 'feature' ? { lon: at[0].toFixed(6), lat: at[1].toFixed(6) } : {}),
          s,
        ),
      (m) => m.entity(type, id),
    ),
  place: (lon: number, lat: number, radius = 400, s?: AbortSignal) =>
    fusion(() => getJson<Dossier>(withParams('/api/fusion/place', { lon, lat, radius }), s), (m) => m.place(lon, lat, radius)),
  area: (body: { polygon: [number, number][] } | { bbox: [number, number, number, number] }, s?: AbortSignal) =>
    fusion(
      () =>
        getJson<AreaReport>('/api/fusion/area', s, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
        }),
      (m) => m.area(body),
    ),
};

export interface NominatimResult {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  type?: string;
  class?: string;
  boundingbox?: [string, string, string, string];
}

export function geocode(q: string, signal?: AbortSignal) {
  const url =
    'https://nominatim.openstreetmap.org/search?format=json&limit=6&viewbox=152.65,-27.0,153.55,-27.8&bounded=1&q=' + enc(q);
  return getJson<NominatimResult[]>(url, signal);
}

/** Poll helper: calls fn immediately then every ms; pauses while tab hidden. Returns stop(). */
export function poll(fn: (signal: AbortSignal) => Promise<void>, ms: number): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ctrl: AbortController | undefined;
  const tick = async () => {
    if (stopped) return;
    if (document.hidden) {
      timer = setTimeout(tick, 1000);
      return;
    }
    ctrl = new AbortController();
    try {
      await fn(ctrl.signal);
    } catch {
      /* swallow; callers handle errors */
    }
    if (!stopped) timer = setTimeout(tick, ms);
  };
  tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
    ctrl?.abort();
  };
}
