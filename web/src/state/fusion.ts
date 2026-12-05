import { fusionApi, getFusionStatus, onFusionStatus, poll, type FusionStatus } from '../api.ts';
import { SEV_RANK } from '../lib/entity.ts';
import { createStore } from '../lib/store.ts';
import { pointInPolygon } from '../map/geo.ts';
import type { IntelEvent, Severity, SitRep } from '../types.ts';
import { aois } from './aoi.ts';
import { pushToast } from './toasts.ts';

export interface EventFilter {
  severities: Set<Severity>; // empty = all
  categories: Set<IntelEvent['category']>; // empty = all
  q: string;
  range: [number, number] | null; // unix seconds, from timeline brush
}

export interface FusionState {
  status: FusionStatus;
  events: IntelEvent[]; // newest first
  eventsState: 'loading' | 'ready' | 'error';
  eventsError?: string;
  generated?: number;
  /** ids that arrived after the first load, for highlighting */
  fresh: Set<string>;
  /** event id -> watched AOI ids it falls in */
  aoiHits: Map<string, string[]>;
  brief: SitRep | null;
  briefState: 'idle' | 'loading' | 'ready' | 'error';
  briefError?: string;
  filter: EventFilter;
  showOnMap: boolean;
}

export const fusion = createStore<FusionState>({
  status: getFusionStatus(),
  events: [],
  eventsState: 'loading',
  fresh: new Set(),
  aoiHits: new Map(),
  brief: null,
  briefState: 'idle',
  filter: { severities: new Set(), categories: new Set(), q: '', range: null },
  showOnMap: true,
});

onFusionStatus((status) => fusion.set({ status }));

const EVENTS_MS = 15_000;
let started = false;
let firstLoad = true;

export function startFusion() {
  if (started) return;
  started = true;
  poll(async (signal) => {
    try {
      const since = Math.floor(Date.now() / 1000) - 24 * 3600;
      const r = await fusionApi.events({ since, limit: 1500 }, signal);
      ingest(Array.isArray(r?.events) ? r.events : [], r?.generated);
    } catch (e) {
      if (signal.aborted) return;
      fusion.set({ eventsState: fusion.get().events.length ? 'ready' : 'error', eventsError: e instanceof Error ? e.message : String(e) });
    }
  }, EVENTS_MS);
  poll(async (signal) => {
    await loadBrief(signal);
  }, 60_000);
}

export async function loadBrief(signal?: AbortSignal) {
  if (!fusion.get().brief) fusion.set({ briefState: 'loading' });
  try {
    const b = await fusionApi.brief(signal);
    fusion.set({ brief: b, briefState: 'ready', briefError: undefined });
  } catch (e) {
    if (signal?.aborted) return;
    const msg = e instanceof Error ? e.message : String(e);
    // Server still warming up (fresh launch): keep showing "compiling" and retry soon instead of waiting a full poll.
    if (!fusion.get().brief && /\b503\b|warming/i.test(msg)) {
      fusion.set({ briefState: 'loading' });
      clearTimeout(briefRetry);
      briefRetry = setTimeout(() => void loadBrief(), 5000);
      return;
    }
    fusion.set({ briefState: 'error', briefError: msg });
  }
}
let briefRetry: ReturnType<typeof setTimeout> | undefined;

function ingest(list: IntelEvent[], generated?: number) {
  const prev = new Set(fusion.get().events.map((e) => e.id));
  const sorted = list.filter((e) => e && e.id).sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  const fresh = new Set<string>();
  const newcomers: IntelEvent[] = [];
  if (!firstLoad) for (const e of sorted) if (!prev.has(e.id)) (fresh.add(e.id), newcomers.push(e));
  const aoiHits = computeAoiHits(sorted);
  fusion.set({ events: sorted, eventsState: 'ready', eventsError: undefined, generated, fresh, aoiHits });
  if (!firstLoad) notify(newcomers, aoiHits);
  firstLoad = false;
}

export function computeAoiHits(events: IntelEvent[]) {
  const hits = new Map<string, string[]>();
  const watched = aois.get().list.filter((a) => a.watch);
  if (!watched.length) return hits;
  for (const e of events) {
    if (e.lon == null || e.lat == null) continue;
    for (const a of watched) {
      if (pointInPolygon([e.lon, e.lat], a.polygon)) {
        const l = hits.get(e.id) ?? [];
        l.push(a.id);
        hits.set(e.id, l);
      }
    }
  }
  return hits;
}

aois.subscribe(() => fusion.set({ aoiHits: computeAoiHits(fusion.get().events) }));

function notify(newcomers: IntelEvent[], hits: Map<string, string[]>) {
  let n = 0;
  for (const e of newcomers) {
    const inAoi = hits.get(e.id);
    if (SEV_RANK[e.severity] >= SEV_RANK.high || inAoi) {
      if (n++ >= 4) break;
      const aoiName = inAoi ? aois.get().list.find((a) => a.id === inAoi[0])?.name : undefined;
      pushToast({ title: e.title, sub: `${aoiName ? `AOI ${aoiName} · ` : ''}${e.category} · ${e.source}`, severity: e.severity, event: e });
    }
  }
  if (newcomers.length > 4 && n > 4) pushToast({ title: `${newcomers.length} new events`, severity: 'info' });
}

export function filteredEvents(s: FusionState, opts: { ignoreRange?: boolean } = {}) {
  const f = s.filter;
  const q = f.q.trim().toLowerCase();
  return s.events.filter(
    (e) =>
      (!f.severities.size || f.severities.has(e.severity)) &&
      (!f.categories.size || f.categories.has(e.category)) &&
      (opts.ignoreRange || !f.range || (e.time >= f.range[0] && e.time <= f.range[1])) &&
      (!q || `${e.title} ${e.detail ?? ''} ${e.source} ${e.entity?.title ?? ''}`.toLowerCase().includes(q)),
  );
}

export function setFilter(patch: Partial<EventFilter>) {
  fusion.set((s) => ({ filter: { ...s.filter, ...patch } }));
}
