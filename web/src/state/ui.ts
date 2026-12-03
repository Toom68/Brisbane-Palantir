import { createStore } from '../lib/store.ts';

export type DrawMode = 'rect' | 'polygon' | 'circle' | null;

export interface Marker {
  id: string;
  lon: number;
  lat: number;
  label: string;
  created: number;
}

const LS_M = 'bp:markers:v1';
const LS_O = 'bp:overlays:v1';
const read = <T,>(k: string, d: T): T => {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
};

export interface Overlays {
  grid: boolean;
  rings: boolean;
  events: boolean;
  hud: boolean;
}

export const ui = createStore<{
  omnibox: boolean;
  omniboxSeed: string;
  contextMenu: { x: number; y: number; lngLat: [number, number] } | null;
  draw: DrawMode;
  markers: Marker[];
  overlays: Overlays;
}>({
  omnibox: false,
  omniboxSeed: '',
  contextMenu: null,
  draw: null,
  markers: read<Marker[]>(LS_M, []),
  overlays: { grid: false, rings: true, events: true, hud: true, ...read<Partial<Overlays>>(LS_O, {}) },
});

ui.subscribe((s, p) => {
  try {
    if (s.markers !== p.markers) localStorage.setItem(LS_M, JSON.stringify(s.markers));
    if (s.overlays !== p.overlays) localStorage.setItem(LS_O, JSON.stringify(s.overlays));
  } catch {
    /* ignore */
  }
});

export function openOmnibox(seed = '') {
  ui.set({ omnibox: true, omniboxSeed: seed });
}
export function setOverlay<K extends keyof Overlays>(k: K, v: Overlays[K]) {
  ui.set((s) => ({ overlays: { ...s.overlays, [k]: v } }));
}
export function addMarker(lon: number, lat: number, label?: string) {
  const m: Marker = { id: `mk-${Date.now().toString(36)}`, lon, lat, label: label ?? `MK-${String(ui.get().markers.length + 1).padStart(2, '0')}`, created: Date.now() };
  ui.set((s) => ({ markers: [...s.markers, m] }));
  return m;
}
export function removeMarker(id: string) {
  ui.set((s) => ({ markers: s.markers.filter((m) => m.id !== id) }));
}
