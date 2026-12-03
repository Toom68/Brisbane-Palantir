import { api } from '../api.ts';
import type { CatalogEntry } from '../types.ts';
import { app } from './app.ts';

/** Built-in transit layers, rendered by the dedicated transit controller. Merged with server metadata if present. */
export const BUILTIN: CatalogEntry[] = [
  {
    id: 'transit:vehicles',
    source: 'TransLink',
    provider: 'transit',
    title: 'Live vehicles (bus, rail, ferry, tram)',
    description: 'Real-time positions of every TransLink SEQ vehicle from GTFS-RT, animated between polls.',
    theme: 'Transit',
    kind: 'live',
    geometry: 'point',
    dataUrl: '/api/transit/vehicles',
    refreshSeconds: 10,
    tags: ['translink', 'gtfs-rt', 'bus', 'train', 'ferry', 'tram', 'realtime'],
  },
  {
    id: 'transit:stops',
    source: 'TransLink',
    provider: 'transit',
    title: 'Stops & stations',
    description: 'All TransLink stops, stations and ferry terminals (visible from zoom 14). Click for live departures.',
    theme: 'Transit',
    kind: 'static-geo',
    geometry: 'point',
    dataUrl: '/api/transit/stops',
    minZoom: 14,
    tags: ['translink', 'gtfs', 'stops'],
  },
  {
    id: 'transit:network',
    source: 'TransLink',
    provider: 'transit',
    title: 'Route network',
    description: 'All scheduled TransLink route lines, coloured by route.',
    theme: 'Transit',
    kind: 'static-geo',
    geometry: 'line',
    dataUrl: '/api/transit/network',
    tags: ['translink', 'gtfs', 'routes'],
  },
];

/** Layer ids handled by the transit controller rather than the generic layer manager. */
export const CUSTOM_LAYERS = new Set(['transit:vehicles', 'transit:stops']);

export async function loadCatalog() {
  app.set({ catalogState: 'loading' });
  let list: CatalogEntry[] = [];
  let error: string | undefined;
  try {
    list = await api.catalog();
    if (!Array.isArray(list)) throw new Error('Unexpected catalog response');
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    list = [];
  }
  // DEV-only: `?mock` appends synthetic layers (and mock vehicles) for offline UI work.
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('mock')) {
    const { mockCatalog } = await import('../dev/mock.ts');
    list = [...list, ...mockCatalog()];
  }
  setCatalog(list, error);
}

export function setCatalog(list: CatalogEntry[], error?: string) {
  const byId = new Map<string, CatalogEntry>();
  for (const b of BUILTIN) byId.set(b.id, b);
  for (const e of list) {
    if (!e || !e.id) continue;
    const builtin = byId.get(e.id);
    byId.set(e.id, builtin ? { ...builtin, ...e } : e);
  }
  const catalog = [...byId.values()];
  app.set({
    catalog,
    catalogById: byId,
    catalogState: error && list.length === 0 ? 'error' : 'ready',
    catalogError: error,
  });
}
