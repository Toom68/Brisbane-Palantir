import { fusionApi } from '../api.ts';
import { createStore } from '../lib/store.ts';
import type { AreaReport } from '../types.ts';

export interface Aoi {
  id: string;
  name: string;
  shape: 'rect' | 'polygon' | 'circle';
  polygon: [number, number][]; // closed ring
  center?: [number, number];
  radiusM?: number;
  watch: boolean;
  created: number;
}

const LS = 'bp:aois:v1';
function load(): Aoi[] {
  try {
    return JSON.parse(localStorage.getItem(LS) ?? '[]') as Aoi[];
  } catch {
    return [];
  }
}

export interface AoiReportState {
  state: 'loading' | 'ready' | 'error';
  report?: AreaReport;
  error?: string;
}

export const aois = createStore<{ list: Aoi[]; reports: Record<string, AoiReportState> }>({
  list: load(),
  reports: {},
});
aois.subscribe((s, p) => {
  if (s.list !== p.list) {
    try {
      localStorage.setItem(LS, JSON.stringify(s.list));
    } catch {
      /* ignore */
    }
  }
});

let n = load().length;
export function addAoi(a: Omit<Aoi, 'id' | 'name' | 'created' | 'watch'> & { name?: string }): Aoi {
  n++;
  const aoi: Aoi = { ...a, id: `aoi-${Date.now().toString(36)}`, name: a.name ?? `AOI-${String(n).padStart(2, '0')}`, created: Date.now(), watch: false };
  aois.set((s) => ({ list: [...s.list, aoi] }));
  return aoi;
}
export function updateAoi(id: string, patch: Partial<Aoi>) {
  aois.set((s) => ({ list: s.list.map((a) => (a.id === id ? { ...a, ...patch } : a)) }));
}
export function removeAoi(id: string) {
  aois.set((s) => ({ list: s.list.filter((a) => a.id !== id) }));
}

export async function runAoiReport(aoi: Aoi, force = false) {
  const cur = aois.get().reports[aoi.id];
  if (cur && !force && (cur.state === 'loading' || cur.state === 'ready')) return;
  const set = (r: AoiReportState) => aois.set((s) => ({ reports: { ...s.reports, [aoi.id]: r } }));
  set({ state: 'loading', report: cur?.report });
  try {
    const report = await fusionApi.area({ polygon: aoi.polygon });
    set({ state: 'ready', report });
  } catch (e) {
    set({ state: 'error', error: e instanceof Error ? e.message : String(e), report: cur?.report });
  }
}
