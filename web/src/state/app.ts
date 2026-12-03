import type { Geometry } from 'geojson';
import { createStore } from '../lib/store.ts';
import type { CatalogEntry, TransitMode } from '../types.ts';

export type BasemapId = 'dark' | 'light' | 'streets' | 'satellite';

export interface ActiveLayer {
  id: string;
  opacity: number; // 0..1
  visible: boolean;
}

export type LayerState = 'idle' | 'loading' | 'ready' | 'error' | 'zoom';
export interface LayerStatus {
  state: LayerState;
  count?: number;
  truncated?: boolean;
  error?: string;
  updated?: number;
  minZoom?: number;
}

export interface PickedFeature {
  layerId: string;
  layerTitle: string;
  color: string;
  title: string;
  properties: Record<string, unknown>;
  geometry: Geometry | null;
}

export type Selection =
  | { type: 'features'; lngLat: [number, number]; items: PickedFeature[]; index: number }
  | { type: 'vehicle'; id: string }
  | { type: 'stop'; stopId: string; name?: string; lngLat?: [number, number] }
  | null;

export type LeftTab = 'ops' | 'transit' | 'alerts';
export type AppView = 'map' | 'brief' | 'events' | 'graph' | 'cases' | 'data';
/** Apps that render as a side panel over the live map (vs full-screen workspaces). */
export const PANEL_APPS: AppView[] = ['map', 'events', 'data'];

export interface TableTarget {
  layerId: string;
  source: 'records' | 'features';
}

export interface AppState {
  catalog: CatalogEntry[];
  catalogById: Map<string, CatalogEntry>;
  catalogState: 'loading' | 'ready' | 'error';
  catalogError?: string;
  active: ActiveLayer[];
  status: Record<string, LayerStatus>;
  selection: Selection;
  view: AppView;
  leftTab: LeftTab;
  leftOpen: boolean;
  basemap: BasemapId;
  buildings3d: boolean;
  transitModes: Record<TransitMode, boolean>;
  transitRoute: string | null;
  following: boolean;
  table: TableTarget | null;
  mapReady: boolean;
}

export const DEFAULT_ACTIVE: ActiveLayer[] = [
  { id: 'transit:stops', opacity: 1, visible: true },
  { id: 'transit:vehicles', opacity: 1, visible: true },
];

export const app = createStore<AppState>({
  catalog: [],
  catalogById: new Map(),
  catalogState: 'loading',
  active: DEFAULT_ACTIVE,
  status: {},
  selection: null,
  view: 'brief',
  leftTab: 'ops',
  leftOpen: true,
  basemap: 'dark',
  buildings3d: false,
  transitModes: { bus: true, rail: true, ferry: true, tram: true, other: true },
  transitRoute: null,
  following: false,
  table: null,
  mapReady: false,
});

// ---- actions ----

export function setStatus(id: string, patch: Partial<LayerStatus> | null) {
  app.set((s) => {
    const status = { ...s.status };
    if (patch === null) delete status[id];
    else status[id] = { ...(status[id] ?? { state: 'idle' }), ...patch } as LayerStatus;
    return { status };
  });
}

/** Entries with no map geometry open in the table view instead of the map. */
export function isTabular(e: CatalogEntry) {
  return e.kind === 'table' || (e.geometry === 'none' && !e.raster?.tiles?.length && !!e.recordsUrl);
}

export function isActive(id: string) {
  return app.get().active.some((a) => a.id === id);
}

export function toggleLayer(id: string, on?: boolean) {
  const entry = app.get().catalogById.get(id);
  if (entry && isTabular(entry)) {
    openTable(id, 'records');
    return;
  }
  app.set((s) => {
    const exists = s.active.some((a) => a.id === id);
    const want = on ?? !exists;
    if (want === exists) return {};
    return {
      active: want ? [{ id, opacity: 1, visible: true }, ...s.active] : s.active.filter((a) => a.id !== id),
    };
  });
}

export function updateActive(id: string, patch: Partial<ActiveLayer>) {
  app.set((s) => ({ active: s.active.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
}

export function moveActive(id: string, dir: -1 | 1) {
  app.set((s) => {
    const i = s.active.findIndex((a) => a.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= s.active.length) return {};
    const active = s.active.slice();
    [active[i], active[j]] = [active[j], active[i]];
    return { active };
  });
}

export function clearActive() {
  app.set({ active: [] });
}

export function setView(view: AppView) {
  app.set({ view });
}

/** Is the map visible to the user right now (panel apps keep it on screen)? */
export function mapVisible() {
  return PANEL_APPS.includes(app.get().view);
}

export function openTable(layerId: string, source: 'records' | 'features') {
  app.set({ table: { layerId, source } });
}

export function select(sel: Selection) {
  app.set((s) => ({ selection: sel, following: sel?.type === 'vehicle' ? s.following : false }));
}
