import { watch } from '../lib/store.ts';
import { app, type ActiveLayer, type AppView, type BasemapId } from './app.ts';

export interface ViewState {
  center: [number, number];
  zoom: number;
  bearing: number;
  pitch: number;
}

export const DEFAULT_VIEW: ViewState = { center: [153.025, -27.47], zoom: 11.5, bearing: 0, pitch: 0 };
const LS_KEY = 'bp:state:v1';
const BASEMAPS: BasemapId[] = ['dark', 'light', 'streets', 'satellite'];

interface Persisted {
  view?: ViewState;
  active?: ActiveLayer[];
  basemap?: BasemapId;
  buildings3d?: boolean;
  app?: AppView;
}
const VIEWS: AppView[] = ['map', 'brief', 'events', 'graph', 'cases', 'data'];

let view: ViewState = DEFAULT_VIEW;

function encodeLayers(list: ActiveLayer[]): string {
  return list
    .map((a) => {
      let s = encodeURIComponent(a.id);
      if (a.opacity < 0.999 || !a.visible) s += '|' + Math.round(a.opacity * 100);
      if (!a.visible) s += '|h';
      return s;
    })
    .join(',');
}

function decodeLayers(s: string): ActiveLayer[] {
  const out: ActiveLayer[] = [];
  for (const part of s.split(',')) {
    if (!part) continue;
    const [id, op, h] = part.split('|');
    try {
      const o = op ? Math.min(100, Math.max(0, Number(op))) / 100 : 1;
      out.push({ id: decodeURIComponent(id), opacity: Number.isFinite(o) ? o : 1, visible: h !== 'h' });
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}

function parseHash(): Persisted | null {
  const h = location.hash.replace(/^#/, '');
  if (!h) return null;
  // Parse manually: the layers value holds individually percent-encoded ids and must not be decoded wholesale.
  const raw = new Map<string, string>();
  for (const kv of h.split('&')) {
    const i = kv.indexOf('=');
    if (i > 0) raw.set(kv.slice(0, i), kv.slice(i + 1));
  }
  const p = {
    get: (k: string) => {
      const v = raw.get(k);
      if (v == null) return null;
      if (k === 'layers') return v;
      try {
        return decodeURIComponent(v);
      } catch {
        return v;
      }
    },
    has: (k: string) => raw.has(k),
  };
  const out: Persisted = {};
  const m = p.get('map');
  if (m) {
    const [z, lat, lng, b, pt] = m.split('/').map(Number);
    if ([z, lat, lng].every(Number.isFinite)) out.view = { zoom: z, center: [lng, lat], bearing: b || 0, pitch: pt || 0 };
  }
  if (p.has('layers')) out.active = decodeLayers(p.get('layers') ?? '');
  const b = p.get('base') as BasemapId | null;
  if (b && BASEMAPS.includes(b)) out.basemap = b;
  if (p.has('3d')) out.buildings3d = p.get('3d') === '1';
  const v = p.get('app') as AppView | null;
  if (v && VIEWS.includes(v)) out.app = v;
  return out;
}

function readLocal(): Persisted | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return raw ? (JSON.parse(raw) as Persisted) : null;
  } catch {
    return null;
  }
}

/** Load persisted state (URL hash wins over localStorage) into the store; returns initial view. */
export function restore(): ViewState {
  const fromHash = parseHash();
  const local = readLocal();
  const src: Persisted = { ...(local ?? {}), ...(fromHash ?? {}) };
  if (src.view) view = src.view;
  const patch: Partial<ReturnType<typeof app.get>> = {};
  if (src.active) patch.active = src.active;
  if (src.basemap) patch.basemap = src.basemap;
  if (src.buildings3d != null) patch.buildings3d = src.buildings3d;
  // The app the user lands on comes only from the URL; fresh sessions greet with the BRIEF.
  if (fromHash?.app) patch.view = fromHash.app;
  app.set(patch);
  return view;
}

let writeTimer: ReturnType<typeof setTimeout> | undefined;
function schedule() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(write, 300);
}

function write() {
  const s = app.get();
  const p = new Map<string, string>();
  p.set('map', `${view.zoom.toFixed(2)}/${view.center[1].toFixed(5)}/${view.center[0].toFixed(5)}/${Math.round(view.bearing)}/${Math.round(view.pitch)}`);
  p.set('layers', encodeLayers(s.active));
  p.set('base', s.basemap);
  if (s.buildings3d) p.set('3d', '1');
  p.set('app', s.view);
  // URLSearchParams would percent-encode our already-encoded ids twice; build manually.
  const hash = [...p.entries()].map(([k, v]) => `${k}=${k === 'layers' ? v : encodeURIComponent(v).replace(/%2F/g, '/')}`).join('&');
  history.replaceState(null, '', `${location.pathname}${location.search}#${hash}`);
  try {
    const data: Persisted = { view, active: s.active, basemap: s.basemap, buildings3d: s.buildings3d };
    localStorage.setItem(LS_KEY, JSON.stringify(data));
  } catch {
    /* quota / private mode */
  }
}

export function setView(v: ViewState) {
  view = v;
  schedule();
}

export function startPersistence() {
  watch(app, (s) => s.active, schedule);
  watch(app, (s) => s.basemap, schedule);
  watch(app, (s) => s.buildings3d, schedule);
  watch(app, (s) => s.view, schedule);
}
