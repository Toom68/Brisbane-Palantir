// Entity search: prefix + token + light fuzzy matching over static entities (suburbs, stops, routes, Wikidata, assets,
// catalog layers — indexed once per gazetteer version) and live entities (vehicles, aircraft, cameras, incidents, …
// scanned per query). Catalog layers are returned as { type: 'feature', id: 'layer:<layerId>', layerId }.
import type { EntityRef } from '../../../../shared/types.ts';
import { G, assetRef, divisionRef, layerRef, routeRef, sa2Ref, stopRef, suburbRef, wikiRef } from './gazetteer.ts';
import { L, liveRef, transitState, vehicleRef } from './live.ts';

type Hit = EntityRef & { score: number };
interface Doc { text: string; tokens: string[]; boost: number; alt?: string; ref: () => EntityRef }

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const toks = (s: string) => s.split(' ').filter(Boolean);

let idx: Doc[] = [];
let idxVersion = -1;
function build() {
  const docs: Doc[] = [];
  const add = (title: string, boost: number, ref: () => EntityRef, alt?: string) => {
    const text = norm(title);
    if (text) docs.push({ text, tokens: toks(text), boost, alt: alt ? norm(alt) : undefined, ref });
  };
  for (const s of G.suburbs) add(s.name, 30 + (s.bcc ? 5 : 0), () => suburbRef(s), s.code);
  for (const r of G.routes) add(`${r.shortName} ${r.longName}`, r.mode === 'rail' ? 22 : r.mode === 'bus' ? 18 : 20, () => routeRef(r), r.shortName);
  for (const s of G.stops) add(s.name, s.station ? 20 : 8, () => stopRef(s), s.code);
  for (const a of G.assets) add(a.name, 14, () => assetRef(a));
  for (const w of G.wiki) if (!/^(suburb|locality) (of|in) /i.test(w.description ?? '')) add(w.name, 10, () => wikiRef(w)); // suburbs come from ABS
  for (const d of G.divisions) add(`${d.name} police division`, 12, () => divisionRef(d));
  for (const s of G.sa2.values()) if (s.crime) add(`${s.name} SA2`, 6, () => sa2Ref(s));
  for (const l of G.layers) add(l.title, 4, () => layerRef(l), l.id);
  idx = docs;
  idxVersion = G.version;
}

// Damerau-free Levenshtein with early exit (≤ max).
function lev(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// Common abbreviations: a query token also matches document tokens starting with its expansion.
const SYN: Record<string, string[]> = {
  pt: ['point'], st: ['street', 'station', 'saint'], rd: ['road'], stn: ['station'], sta: ['station'], hosp: ['hospital'], uni: ['university'], mt: ['mount'],
  ave: ['avenue'], hwy: ['highway'], mwy: ['motorway'], cnr: ['corner'], nth: ['north'], sth: ['south'], ck: ['creek'], pde: ['parade'], tce: ['terrace'],
};
const tokMatch = (x: string, t: string) => x.startsWith(t) || (SYN[t]?.some((s) => x.startsWith(s)) ?? false);

// Score a document for query q (normalised) with tokens qt. 0 = no match.
function score(d: { text: string; tokens: string[]; alt?: string }, q: string, qt: string[], fuzzy: boolean): number {
  if (d.text === q || d.alt === q) return 100;
  if (d.text.startsWith(q)) return 80 - Math.min(20, (d.text.length - q.length) / 3);
  if (d.alt && d.alt.startsWith(q)) return 70;
  // every query token prefixes some document token
  let all = true, firstAt = -1;
  for (const t of qt) {
    const i = d.tokens.findIndex((x) => tokMatch(x, t));
    if (i < 0) { all = false; break; }
    if (firstAt < 0) firstAt = i;
  }
  if (all) return 60 - Math.min(15, firstAt * 3) - Math.min(10, d.tokens.length - qt.length);
  if (q.length >= 3 && d.text.includes(q)) return 35;
  if (!fuzzy) return 0;
  // fuzzy: each query token (≥ 4 chars) within edit distance 1 (2 for ≥ 7 chars) of some doc token prefix
  let hits = 0;
  for (const t of qt) {
    if (t.length < 4) { if (d.tokens.some((x) => tokMatch(x, t))) hits++; else return 0; continue; }
    const max = t.length >= 7 ? 2 : 1;
    if (d.tokens.some((x) => x[0] === t[0] && x.length >= t.length - max && (lev(t, x.slice(0, t.length), max) <= max || lev(t, x, max) <= max))) hits++;
    else return 0;
  }
  return hits === qt.length ? 22 : 0;
}

export function search(qRaw: string, limit = 20, types?: Set<string>): Hit[] {
  const q = norm(qRaw).replace(/\bcbd\b/, 'brisbane city');
  if (!q) return [];
  if (idxVersion !== G.version) build();
  const qt = toks(q);
  const out: { s: number; ref: () => EntityRef }[] = [];
  const consider = (d: { text: string; tokens: string[]; alt?: string }, boost: number, ref: () => EntityRef, fuzzy: boolean) => {
    const s = score(d, q, qt, fuzzy);
    if (s > 0) out.push({ s: s + boost, ref });
  };
  const ok = (t: string) => !types || types.has(t);
  // live entities
  const live: { text: string; tokens: string[]; alt?: string; boost: number; ref: () => EntityRef; type: string }[] = [];
  for (const e of L.ents) {
    if (!ok(e.type) || e.kind === 'hotspot') continue;
    const alt = e.type === 'aircraft' ? norm(`${e.props.registration ?? ''} ${e.props.icao24 ?? ''}`) : e.type === 'incident' ? norm(String(e.props.road ?? '')) : undefined;
    const text = norm(e.title);
    live.push({ text, tokens: toks(`${text} ${alt ?? ''}`), alt, boost: e.type === 'incident' ? 16 : e.type === 'camera' ? 12 : 10, ref: () => liveRef(e), type: e.type });
  }
  if (ok('vehicle'))
    for (const f of transitState.vehicles) {
      const v = f.properties;
      const text = norm(`${v.routeShortName ?? ''} ${v.headsign ?? ''}`);
      const alt = norm(v.label ?? v.id);
      live.push({ text, tokens: toks(`${text} ${alt} ${norm(v.id)}`), alt, boost: 6, ref: () => vehicleRef(f), type: 'vehicle' });
    }
  const typeOf = (r: EntityRef) => r.type;
  // first pass without fuzzy; second pass with fuzzy only if too few results
  for (const fuzzy of [false, true]) {
    if (fuzzy && (out.length >= limit || q.length < 4)) break;
    if (fuzzy) out.length = 0;
    for (const d of idx) consider(d, d.boost, d.ref, fuzzy);
    for (const d of live) consider(d, d.boost, d.ref, fuzzy);
  }
  out.sort((a, b) => b.s - a.s);
  const res: Hit[] = [];
  const seen = new Set<string>();
  for (const o of out) {
    if (res.length >= limit) break;
    const r = o.ref();
    if (!ok(typeOf(r))) continue;
    const k = `${r.type}:${r.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    res.push({ ...r, score: Math.round(o.s) });
  }
  return res;
}
export const indexSize = () => idx.length;
