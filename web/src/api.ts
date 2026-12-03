import type { FeatureCollection, LineString, Point } from 'geojson';
import type { RecordsResponse } from '../../shared/types.ts';
import type {
  CatalogEntry,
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

export async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, headers: { accept: 'application/json' } });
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
