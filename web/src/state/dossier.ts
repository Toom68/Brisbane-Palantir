import { fusionApi } from '../api.ts';
import { entityKey, hasCoords, TYPE_LABEL } from '../lib/entity.ts';
import { featureTitle } from '../lib/format.ts';
import { createStore } from '../lib/store.ts';
import type { Dossier, EntityRef, IntelEvent } from '../types.ts';
import { app } from './app.ts';
import { aois } from './aoi.ts';

export interface PickRef {
  ref: EntityRef;
  props?: Record<string, unknown>;
  color?: string;
  layerTitle?: string;
}

export type DossierTarget =
  | { kind: 'entity'; ref: EntityRef; props?: Record<string, unknown>; picks?: PickRef[] }
  | { kind: 'place'; lon: number; lat: number; radius: number }
  | { kind: 'aoi'; aoiId: string }
  | { kind: 'event'; event: IntelEvent };

export interface DossierTab {
  id: string;
  history: DossierTarget[];
  index: number;
}

export const targetKey = (t: DossierTarget) =>
  t.kind === 'entity' ? entityKey(t.ref) : t.kind === 'place' ? `place:${t.lon.toFixed(5)},${t.lat.toFixed(5)},${t.radius}` : t.kind === 'aoi' ? `aoi:${t.aoiId}` : `event:${t.event.id}`;

export function targetTitle(t: DossierTarget): string {
  switch (t.kind) {
    case 'entity':
      return t.ref.title || `${TYPE_LABEL[t.ref.type] ?? t.ref.type} ${t.ref.id}`;
    case 'place':
      return `${t.lat.toFixed(4)}, ${t.lon.toFixed(4)}`;
    case 'aoi':
      return aois.get().list.find((a) => a.id === t.aoiId)?.name ?? t.aoiId;
    case 'event':
      return t.event.title;
  }
}

export function targetCoords(t: DossierTarget): [number, number] | null {
  if (t.kind === 'entity') return hasCoords(t.ref) ? [t.ref.lon, t.ref.lat] : null;
  if (t.kind === 'place') return [t.lon, t.lat];
  if (t.kind === 'event') return hasCoords(t.event) ? [t.event.lon, t.event.lat] : null;
  return null;
}

export const dossiers = createStore<{ tabs: DossierTab[]; active: string | null }>({ tabs: [], active: null });

let seq = 1;
const MAX_TABS = 8;

export function activeTarget(): DossierTarget | null {
  const s = dossiers.get();
  const tab = s.tabs.find((t) => t.id === s.active);
  return tab ? tab.history[tab.index] : null;
}

/**
 * Open a target. `pivot` navigates inside the active tab (breadcrumb history); otherwise
 * a matching tab is focused or a new tab is created.
 */
export function openTarget(target: DossierTarget, opts: { pivot?: boolean } = {}) {
  const key = targetKey(target);
  dossiers.set((s) => {
    const cur = s.tabs.find((t) => t.id === s.active);
    if (opts.pivot && cur) {
      if (targetKey(cur.history[cur.index]) === key) return {};
      const history = [...cur.history.slice(0, cur.index + 1), target];
      return { tabs: s.tabs.map((t) => (t === cur ? { ...t, history, index: history.length - 1 } : t)) };
    }
    const existing = s.tabs.find((t) => targetKey(t.history[t.index]) === key);
    if (existing) {
      // refresh payload (e.g. new picks) but keep history
      const history = existing.history.slice();
      history[existing.index] = target;
      return { active: existing.id, tabs: s.tabs.map((t) => (t === existing ? { ...t, history } : t)) };
    }
    const tab: DossierTab = { id: `t${seq++}`, history: [target], index: 0 };
    const tabs = [...s.tabs, tab].slice(-MAX_TABS);
    return { tabs, active: tab.id };
  });
  // Opening a dossier from a full-screen app keeps the user there; the dock overlays every app.
  void app;
}

export function go(delta: -1 | 1) {
  dossiers.set((s) => ({
    tabs: s.tabs.map((t) => (t.id === s.active ? { ...t, index: Math.max(0, Math.min(t.history.length - 1, t.index + delta)) } : t)),
  }));
}

export function goTo(index: number) {
  dossiers.set((s) => ({ tabs: s.tabs.map((t) => (t.id === s.active ? { ...t, index } : t)) }));
}

export function closeTab(id: string) {
  dossiers.set((s) => {
    const i = s.tabs.findIndex((t) => t.id === id);
    const tabs = s.tabs.filter((t) => t.id !== id);
    const active = s.active === id ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : s.active;
    return { tabs, active };
  });
}

export function closeAll() {
  dossiers.set({ tabs: [], active: null });
}

export function activateTab(id: string) {
  dossiers.set({ active: id });
}

// ---------------- dossier data (cached fetches + local fallbacks) ----------------

export interface DossierData {
  state: 'loading' | 'ready' | 'error';
  dossier?: Dossier;
  /** true when built locally because the fusion API could not resolve the entity */
  local?: boolean;
  error?: string;
  t: number;
}

export const dossierData = createStore<{ map: Map<string, DossierData> }>({ map: new Map() });
const inflight = new Map<string, Promise<void>>();

function put(key: string, d: DossierData) {
  dossierData.set((s) => {
    const map = new Map(s.map);
    map.set(key, d);
    // bound cache size
    if (map.size > 200) map.delete(map.keys().next().value!);
    return { map };
  });
}

export function localDossier(ref: EntityRef, props?: Record<string, unknown>): Dossier {
  return {
    entity: ref,
    properties: props ?? {},
    links: [],
    events: [],
    updated: Math.floor(Date.now() / 1000),
  };
}

/** Fetch (or refresh) the dossier for a target; returns the cache key. */
export function loadDossier(t: DossierTarget, force = false): string {
  const key = targetKey(t);
  const cur = dossierData.get().map.get(key);
  if (!force && cur && (cur.state === 'loading' || Date.now() - cur.t < 30_000)) return key;
  if (inflight.has(key)) return key;
  if (t.kind === 'aoi' || t.kind === 'event') return key;
  if (!cur) put(key, { state: 'loading', t: Date.now() });
  const p = (async () => {
    try {
      let d: Dossier;
      if (t.kind === 'place') d = await fusionApi.place(t.lon, t.lat, t.radius);
      else {
        const r = t.ref;
        const at: [number, number] | null = hasCoords(r) ? [r.lon, r.lat] : null;
        try {
          d = await fusionApi.entity(r.type, r.id, at);
        } catch (e) {
          // Typed live-feed features the ontology doesn't know by id: retry as a generic map feature.
          if (r.type === 'feature' || !r.layerId) throw e;
          d = await fusionApi.entity('feature', `${r.layerId}|${at ? `@${at[0].toFixed(6)},${at[1].toFixed(6)}` : r.id}`, at);
        }
        if (!d || !d.entity) throw new Error('Empty dossier');
      }
      put(key, { state: 'ready', dossier: normalise(d), t: Date.now() });
    } catch (e) {
      if (t.kind === 'entity') {
        // Unknown to fusion: show what we know locally (feature attributes from the map).
        put(key, { state: 'ready', dossier: localDossier(t.ref, t.props), local: true, error: e instanceof Error ? e.message : String(e), t: Date.now() });
      } else put(key, { state: 'error', error: e instanceof Error ? e.message : String(e), t: Date.now() });
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return key;
}

function normalise(d: Dossier): Dossier {
  return {
    ...d,
    properties: d.properties ?? {},
    links: Array.isArray(d.links) ? d.links.filter((l) => l?.entity?.type && l.entity.id != null) : [],
    events: Array.isArray(d.events) ? d.events : [],
  };
}

/** Fetch a dossier for graph expansion etc. (shares the cache). */
export async function fetchDossier(ref: EntityRef): Promise<Dossier | null> {
  const t: DossierTarget = { kind: 'entity', ref };
  const key = loadDossier(t);
  await inflight.get(key);
  return dossierData.get().map.get(key)?.dossier ?? null;
}

export function refFromProps(layerId: string, layerTitle: string, props: Record<string, unknown>, coords: [number, number] | null): EntityRef {
  return { type: 'feature', id: layerId, title: featureTitle(props, layerTitle), subtitle: layerTitle, lon: coords?.[0], lat: coords?.[1], layerId };
}
