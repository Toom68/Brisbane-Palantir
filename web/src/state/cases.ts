import { entityKey } from '../lib/entity.ts';
import { downloadText } from '../lib/format.ts';
import { createStore } from '../lib/store.ts';
import type { EntityLink, EntityRef } from '../types.ts';
import { pushToast } from './toasts.ts';

export interface CaseEntity {
  ref: EntityRef;
  added: number;
  note?: string;
}
export interface CaseNote {
  id: string;
  text: string;
  time: number;
  entity?: string; // entity key
}
export interface GraphEdge {
  a: string;
  b: string;
  rel: string;
}
export interface Case {
  id: string;
  name: string;
  created: number;
  updated: number;
  entities: CaseEntity[];
  notes: CaseNote[];
  graph: { extra: EntityRef[]; edges: GraphEdge[]; expanded: string[] };
}

const LS = 'bp:cases:v1';
function load(): { cases: Case[]; activeId: string | null } {
  try {
    const raw = JSON.parse(localStorage.getItem(LS) ?? 'null');
    if (raw && Array.isArray(raw.cases)) return { cases: raw.cases.map(fix), activeId: raw.activeId ?? raw.cases[0]?.id ?? null };
  } catch {
    /* ignore */
  }
  return { cases: [], activeId: null };
}
function fix(c: Partial<Case>): Case {
  return {
    id: c.id ?? `case-${Date.now().toString(36)}`,
    name: c.name ?? 'Untitled investigation',
    created: c.created ?? Date.now(),
    updated: c.updated ?? Date.now(),
    entities: c.entities ?? [],
    notes: c.notes ?? [],
    graph: { extra: c.graph?.extra ?? [], edges: c.graph?.edges ?? [], expanded: c.graph?.expanded ?? [] },
  };
}

export const cases = createStore<{ cases: Case[]; activeId: string | null; showOnMap: boolean }>({ ...load(), showOnMap: true });
cases.subscribe((s, p) => {
  if (s.cases !== p.cases || s.activeId !== p.activeId) {
    try {
      localStorage.setItem(LS, JSON.stringify({ cases: s.cases, activeId: s.activeId }));
    } catch {
      /* ignore */
    }
  }
});

export const activeCase = () => {
  const s = cases.get();
  return s.cases.find((c) => c.id === s.activeId) ?? null;
};

function mutate(id: string, fn: (c: Case) => Case) {
  cases.set((s) => ({ cases: s.cases.map((c) => (c.id === id ? { ...fn(c), updated: Date.now() } : c)) }));
}

export function createCase(name?: string): Case {
  const n = cases.get().cases.length + 1;
  const c = fix({ id: `case-${Date.now().toString(36)}`, name: name?.trim() || `Investigation ${String(n).padStart(3, '0')}` });
  cases.set((s) => ({ cases: [c, ...s.cases], activeId: c.id }));
  return c;
}
export const renameCase = (id: string, name: string) => mutate(id, (c) => ({ ...c, name }));
export function deleteCase(id: string) {
  cases.set((s) => {
    const list = s.cases.filter((c) => c.id !== id);
    return { cases: list, activeId: s.activeId === id ? (list[0]?.id ?? null) : s.activeId };
  });
}
export const setActiveCase = (id: string) => cases.set({ activeId: id });

export function addToCase(ref: EntityRef, caseId?: string) {
  const c = (caseId && cases.get().cases.find((x) => x.id === caseId)) || activeCase() || createCase();
  const key = entityKey(ref);
  if (c.entities.some((e) => entityKey(e.ref) === key)) {
    pushToast({ title: `Already in ${c.name}`, sub: ref.title, severity: 'info' }, 3000);
    return c;
  }
  mutate(c.id, (x) => ({ ...x, entities: [...x.entities, { ref: slim(ref), added: Date.now() }], graph: { ...x.graph, extra: x.graph.extra.filter((e) => entityKey(e) !== key) } }));
  pushToast({ title: `Added to ${c.name}`, sub: ref.title, severity: 'low', entity: ref }, 3500);
  return c;
}
export const removeFromCase = (caseId: string, key: string) =>
  mutate(caseId, (c) => ({
    ...c,
    entities: c.entities.filter((e) => entityKey(e.ref) !== key),
    graph: { ...c.graph, edges: c.graph.edges.filter((e) => e.a !== key && e.b !== key) },
  }));
export const setEntityNote = (caseId: string, key: string, note: string) =>
  mutate(caseId, (c) => ({ ...c, entities: c.entities.map((e) => (entityKey(e.ref) === key ? { ...e, note } : e)) }));
export const addNote = (caseId: string, text: string, entity?: string) =>
  mutate(caseId, (c) => ({ ...c, notes: [{ id: `n-${Date.now().toString(36)}`, text, time: Date.now(), entity }, ...c.notes] }));
export const removeNote = (caseId: string, id: string) => mutate(caseId, (c) => ({ ...c, notes: c.notes.filter((n) => n.id !== id) }));

/** Merge a dossier's links into a case graph (expand). */
export function expandInGraph(caseId: string, from: EntityRef, links: EntityLink[], limit = 24) {
  const fk = entityKey(from);
  mutate(caseId, (c) => {
    const known = new Set([...c.entities.map((e) => entityKey(e.ref)), ...c.graph.extra.map(entityKey)]);
    const extra = c.graph.extra.slice();
    const edges = c.graph.edges.slice();
    const ek = new Set(edges.map((e) => `${e.a}|${e.b}|${e.rel}`));
    if (!known.has(fk)) {
      extra.push(slim(from));
      known.add(fk);
    }
    for (const l of links.slice(0, limit)) {
      const k = entityKey(l.entity);
      if (!known.has(k)) {
        extra.push(slim(l.entity));
        known.add(k);
      }
      const id = `${fk}|${k}|${l.rel}`;
      if (!ek.has(id) && !ek.has(`${k}|${fk}|${l.rel}`)) {
        edges.push({ a: fk, b: k, rel: l.rel });
        ek.add(id);
      }
    }
    return { ...c, graph: { extra, edges, expanded: [...new Set([...c.graph.expanded, fk])] } };
  });
}

/** Record edges between existing case nodes only (no new nodes). */
export function linkExisting(caseId: string, from: EntityRef, links: EntityLink[]) {
  const fk = entityKey(from);
  mutate(caseId, (c) => {
    const known = new Set([...c.entities.map((e) => entityKey(e.ref)), ...c.graph.extra.map(entityKey)]);
    const edges = c.graph.edges.slice();
    const ek = new Set(edges.map((e) => `${e.a}|${e.b}|${e.rel}`));
    let changed = false;
    for (const l of links) {
      const k = entityKey(l.entity);
      if (!known.has(k) || k === fk) continue;
      if (ek.has(`${fk}|${k}|${l.rel}`) || ek.has(`${k}|${fk}|${l.rel}`)) continue;
      edges.push({ a: fk, b: k, rel: l.rel });
      ek.add(`${fk}|${k}|${l.rel}`);
      changed = true;
    }
    return changed ? { ...c, graph: { ...c.graph, edges } } : c;
  });
}

export const removeGraphNode = (caseId: string, key: string) =>
  mutate(caseId, (c) => ({
    ...c,
    graph: { extra: c.graph.extra.filter((e) => entityKey(e) !== key), edges: c.graph.edges.filter((e) => e.a !== key && e.b !== key), expanded: c.graph.expanded.filter((k) => k !== key) },
  }));

function slim(r: EntityRef): EntityRef {
  const { type, id, title, subtitle, lon, lat, layerId } = r;
  return { type, id, title, subtitle, lon, lat, layerId };
}

export function exportCase(id: string) {
  const c = cases.get().cases.find((x) => x.id === id);
  if (!c) return;
  downloadText(`${c.name.replace(/[^a-z0-9_-]+/gi, '_')}.case.json`, JSON.stringify({ format: 'brisbane-sentinel-case', version: 1, case: c }, null, 2), 'application/json');
}

export function importCases(text: string): number {
  const j = JSON.parse(text);
  const list: Partial<Case>[] = j?.case ? [j.case] : Array.isArray(j?.cases) ? j.cases : Array.isArray(j) ? j : [];
  if (!list.length) throw new Error('No cases found in file');
  const existing = new Set(cases.get().cases.map((c) => c.id));
  const add = list.map((c) => fix({ ...c, id: c.id && !existing.has(c.id) ? c.id : `case-${Math.random().toString(36).slice(2, 9)}` }));
  cases.set((s) => ({ cases: [...add, ...s.cases], activeId: add[0].id }));
  return add.length;
}
