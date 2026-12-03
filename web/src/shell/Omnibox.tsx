import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fusionApi, geocode, type NominatimResult, type SearchResult } from '../api.ts';
import { EntityIcon } from '../components/EntityIcon.tsx';
import { entityKey, TYPE_COLOR, TYPE_LABEL, TYPE_ORDER } from '../lib/entity.ts';
import { scoreMatch, tokenize } from '../lib/search.ts';
import { useStore } from '../lib/store.ts';
import { entryColor } from '../map/layerManager.ts';
import { transitCtl } from '../map/transit.ts';
import { app, isActive, setView, toggleLayer, type AppView, type BasemapId } from '../state/app.ts';
import { createCase } from '../state/cases.ts';
import { closeAll } from '../state/dossier.ts';
import { fusion } from '../state/fusion.ts';
import { flyTo, openEntity, trackVehicle } from '../state/nav.ts';
import { pushToast } from '../state/toasts.ts';
import { transit } from '../state/transit.ts';
import { setOverlay, ui, type DrawMode } from '../state/ui.ts';
import type { EntityRef, EntityType } from '../types.ts';

interface Item {
  key: string;
  group: string;
  icon: ReactNode;
  title: string;
  sub?: string;
  hint?: string;
  /** keep the omnibox open after running (e.g. it rewrites the input) */
  keep?: boolean;
  run: () => void;
}

const APPS: AppView[] = ['brief', 'map', 'events', 'graph', 'cases', 'data'];
const BASEMAPS: BasemapId[] = ['dark', 'light', 'streets', 'satellite'];

interface Cmd {
  id: string;
  title: string;
  sub: string;
  /** prefix words that select this command; the rest of the input is its argument */
  words: string[];
  arg?: string;
}
const COMMANDS: Cmd[] = [
  { id: 'layer', title: 'layer: …', sub: 'Find a data layer and add it to the map', words: ['layer', 'layers', 'l'], arg: 'name' },
  { id: 'goto', title: 'go to …', sub: 'Geocode a place / suburb / address and fly there', words: ['go to', 'goto', 'go', 'fly'], arg: 'place' },
  { id: 'track', title: 'track vehicle …', sub: 'Follow a TransLink vehicle by fleet number or id', words: ['track vehicle', 'track', 'follow'], arg: 'fleet no.' },
  { id: 'case', title: 'new investigation …', sub: 'Create an investigation (case) and make it active', words: ['new investigation', 'new case', 'case', 'investigation'], arg: 'name' },
  { id: 'draw', title: 'draw AOI rect | polygon | circle', sub: 'Draw an area of interest and analyse it', words: ['draw aoi', 'draw', 'aoi'], arg: 'shape' },
  { id: 'open', title: 'open app …', sub: 'brief · map · events · graph · cases · data', words: ['open', 'app'], arg: 'app' },
  { id: 'basemap', title: 'basemap …', sub: 'dark · light · streets · satellite', words: ['basemap', 'base'], arg: 'style' },
  { id: 'toggle', title: 'toggle 3d | grid | rings | events | hud', sub: 'Toggle map overlays', words: ['toggle'], arg: 'overlay' },
  { id: 'clear', title: 'close all dossiers', sub: 'Close every open dossier tab', words: ['close all', 'clear'] },
];

function matchCommand(input: string): { cmd: Cmd; arg: string }[] {
  const q = input.trim().toLowerCase();
  if (!q) return COMMANDS.map((cmd) => ({ cmd, arg: '' }));
  const out: { cmd: Cmd; arg: string }[] = [];
  for (const cmd of COMMANDS) {
    const w = cmd.words.find((w) => q === w || q.startsWith(w + ' ') || q.startsWith(w + ':'));
    if (w) out.push({ cmd, arg: q.slice(w.length).replace(/^[:\s]+/, '') });
    else if (cmd.words.some((w) => w.startsWith(q)) || cmd.title.toLowerCase().includes(q)) out.push({ cmd, arg: '' });
  }
  return out.sort((a, b) => Number(!!b.arg) - Number(!!a.arg));
}

export function Omnibox() {
  const open = useStore(ui, (s) => s.omnibox);
  if (!open) return null;
  return <OmniboxInner />;
}

function OmniboxInner() {
  const seed = useStore(ui, (s) => s.omniboxSeed);
  const [q, setQ] = useState(seed);
  const [cursor, setCursor] = useState(0);
  const [remote, setRemote] = useState<SearchResult[]>([]);
  const [places, setPlaces] = useState<NominatimResult[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const catalog = useStore(app, (s) => s.catalog);
  const routes = useStore(transit, (s) => s.routes);
  const stops = useStore(transit, (s) => s.stops);
  const isCmd = q.startsWith('>');
  const body = isCmd ? q.slice(1) : q;
  const close = () => ui.set({ omnibox: false });

  useEffect(() => {
    inputRef.current?.focus();
    transitCtl.loadStops();
  }, []);

  // fusion entity search
  useEffect(() => {
    const t = body.trim();
    if (isCmd || t.length < 2) {
      setRemote([]);
      return;
    }
    const ctrl = new AbortController();
    const h = setTimeout(() => {
      setLoading(true);
      fusionApi
        .search(t, 40, ctrl.signal)
        .then((r) => setRemote(Array.isArray(r?.results) ? r.results : []))
        .catch(() => setRemote([]))
        .finally(() => setLoading(false));
    }, 140);
    return () => {
      clearTimeout(h);
      ctrl.abort();
    };
  }, [body, isCmd]);

  // geocoding (plain search ≥3 chars, or "> go to …")
  const cmdMatches = useMemo(() => (isCmd ? matchCommand(body) : []), [isCmd, body]);
  const geoQuery = isCmd ? (cmdMatches[0]?.cmd.id === 'goto' ? cmdMatches[0].arg : '') : body.trim().length >= 3 ? body.trim() : '';
  useEffect(() => {
    if (geoQuery.length < 3) {
      setPlaces([]);
      return;
    }
    const ctrl = new AbortController();
    const h = setTimeout(() => {
      geocode(geoQuery, ctrl.signal)
        .then((r) => setPlaces(Array.isArray(r) ? r.slice(0, 5) : []))
        .catch(() => {});
    }, 420);
    return () => {
      clearTimeout(h);
      ctrl.abort();
    };
  }, [geoQuery]);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const ent = (r: EntityRef, group: string, sub?: string): Item => ({
      key: `e:${entityKey(r)}`,
      group,
      icon: <EntityIcon type={r.type} size={14} color={TYPE_COLOR[r.type]} />,
      title: r.title,
      sub: sub ?? r.subtitle,
      hint: r.type === 'feature' ? r.id.split('|')[0] : r.id,
      run: () => openEntity(r, { showMap: true }),
    });
    const placeItem = (p: NominatimResult): Item => ({
      key: `p:${p.place_id}`,
      group: 'Places (geocoder)',
      icon: <EntityIcon type="place" size={14} />,
      title: p.display_name.split(',').slice(0, 2).join(','),
      sub: p.display_name.split(',').slice(2, 4).join(','),
      run: () => {
        if (app.get().view !== 'map') setView('map');
        flyTo(Number(p.lon), Number(p.lat), 15);
      },
    });
    const layerItems = (term: string, n: number) => {
      const tokens = tokenize(term);
      if (!tokens.length) return [];
      return catalog
        .map((e) => ({ e, s: scoreMatch({ primary: e.title.toLowerCase(), secondary: `${e.id} ${e.theme} ${(e.tags ?? []).join(' ')}`.toLowerCase() }, tokens) - (/archive|superseded/i.test(e.theme) ? 40 : 0) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, n)
        .map(
          ({ e }): Item => ({
            key: `l:${e.id}`,
            group: 'Data layers',
            icon: <span className="swatch" style={{ background: entryColor(e) }} />,
            title: e.title,
            sub: `${e.theme} · ${e.source}`,
            hint: isActive(e.id) ? 'ON MAP' : e.kind,
            run: () => {
              toggleLayer(e.id, true);
              if (app.get().view !== 'map' && app.get().view !== 'data') setView('map');
            },
          }),
        );
    };

    if (isCmd) {
      for (const { cmd, arg } of cmdMatches) {
        const base = { group: 'Commands', icon: <span className="cmd-glyph">›</span> };
        switch (cmd.id) {
          case 'layer':
            if (arg) out.push(...layerItems(arg, 10));
            else out.push({ ...base, key: cmd.id, title: cmd.title, sub: cmd.sub, keep: true, run: () => setQ('>layer ') });
            break;
          case 'goto':
            if (arg) out.push(...places.map(placeItem));
            else out.push({ ...base, key: cmd.id, title: cmd.title, sub: cmd.sub, keep: true, run: () => setQ('>go to ') });
            break;
          case 'track': {
            if (arg) {
              const ql = arg.toLowerCase();
              const vs = transitCtl
                .vehicleList()
                .filter((v) => (v.label ?? '').toLowerCase().startsWith(ql) || v.id.toLowerCase().startsWith(ql) || (v.routeShortName ?? '').toLowerCase() === ql)
                .slice(0, 10);
              for (const v of vs)
                out.push({
                  ...base,
                  key: `v:${v.id}`,
                  icon: <EntityIcon type={v.mode === 'other' ? 'vehicle' : v.mode} size={14} color={TYPE_COLOR.vehicle} />,
                  title: `Track #${v.label ?? v.id} — ${v.routeShortName ?? ''} → ${v.headsign ?? ''}`,
                  sub: v.mode,
                  run: () => trackVehicle(v.id, `${v.routeShortName ?? ''} → ${v.headsign ?? ''}`),
                });
              if (!vs.length) out.push({ ...base, key: 'track-id', title: `Track vehicle id “${arg}”`, sub: 'Not currently in the live feed', run: () => trackVehicle(arg) });
            } else out.push({ ...base, key: cmd.id, title: cmd.title, sub: cmd.sub, keep: true, run: () => setQ('>track vehicle ') });
            break;
          }
          case 'case':
            out.push({
              ...base,
              key: cmd.id,
              title: arg ? `New investigation “${arg}”` : 'New investigation',
              sub: cmd.sub,
              run: () => {
                const c = createCase(arg);
                pushToast({ title: `Created ${c.name}`, severity: 'low' }, 3000);
                setView('cases');
              },
            });
            break;
          case 'draw':
            for (const m of ['rect', 'polygon', 'circle'] as NonNullable<DrawMode>[])
              if (!arg || m.startsWith(arg) || (arg === 'rectangle' && m === 'rect') || (arg === 'radius' && m === 'circle'))
                out.push({
                  ...base,
                  key: `draw-${m}`,
                  icon: <EntityIcon type="aoi" size={14} />,
                  title: `Draw AOI — ${m === 'rect' ? 'rectangle' : m === 'circle' ? 'radius circle' : 'polygon'}`,
                  sub: m === 'polygon' ? 'Click vertices · double-click / Enter to finish · Esc cancels' : 'Drag on the map · Esc cancels',
                  run: () => {
                    setView('map');
                    ui.set({ draw: m });
                  },
                });
            break;
          case 'open':
            for (const a of APPS)
              if (!arg || a.startsWith(arg)) out.push({ ...base, key: `open-${a}`, title: `Open ${a.toUpperCase()}`, sub: 'Application', run: () => setView(a) });
            break;
          case 'basemap':
            for (const b of BASEMAPS) if (!arg || b.startsWith(arg)) out.push({ ...base, key: `bm-${b}`, title: `Basemap: ${b}`, sub: 'Map style', run: () => app.set({ basemap: b }) });
            break;
          case 'toggle': {
            const o = ui.get().overlays;
            const opts: [string, string, () => void][] = [
              ['3d', `3D buildings (${app.get().buildings3d ? 'on' : 'off'})`, () => app.set({ buildings3d: !app.get().buildings3d })],
              ['grid', `Coordinate grid (${o.grid ? 'on' : 'off'})`, () => setOverlay('grid', !o.grid)],
              ['rings', `Range rings (${o.rings ? 'on' : 'off'})`, () => setOverlay('rings', !o.rings)],
              ['events', `Events layer (${fusion.get().showOnMap ? 'on' : 'off'})`, () => fusion.set({ showOnMap: !fusion.get().showOnMap })],
              ['hud', `HUD (${o.hud ? 'on' : 'off'})`, () => setOverlay('hud', !o.hud)],
            ];
            for (const [k, t, fn] of opts) if (!arg || k.startsWith(arg)) out.push({ ...base, key: `tg-${k}`, title: `Toggle ${t}`, sub: 'Overlay', run: fn });
            break;
          }
          case 'clear':
            out.push({ ...base, key: cmd.id, title: cmd.title, sub: cmd.sub, run: closeAll });
            break;
        }
      }
      return out;
    }

    const t = body.trim();
    if (!t) return out;
    // entities: fusion results first, grouped by type
    const seen = new Set<string>();
    const byType = new Map<EntityType, SearchResult[]>();
    for (const r of remote) {
      if (!r?.type) continue;
      const k = entityKey(r);
      if (seen.has(k) || (r.type === 'feature' && r.id.startsWith('layer:'))) continue;
      seen.add(k);
      if (!byType.has(r.type)) byType.set(r.type, []);
      byType.get(r.type)!.push(r);
    }
    // local fallback for transit entities when fusion is unavailable
    const tokens = tokenize(t);
    if (routes && !byType.has('route')) {
      const rs = routes
        .map((r) => ({ r, s: (r.shortName?.toLowerCase() === t.toLowerCase() ? 500 : 0) + scoreMatch({ primary: (r.shortName ?? '').toLowerCase(), secondary: (r.longName ?? '').toLowerCase() }, tokens) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 4);
      if (rs.length) byType.set('route', rs.map(({ r }) => ({ type: 'route', id: r.routeId, title: `${r.shortName} ${r.longName ?? ''}`.trim(), subtitle: `${r.mode} route` })));
    }
    if (stops && !byType.has('stop')) {
      const ss: { s: number; r: SearchResult }[] = [];
      for (const f of stops.features) {
        const sc = scoreMatch({ primary: (f.properties.name ?? '').toLowerCase(), secondary: `${f.properties.code ?? ''}`.toLowerCase() }, tokens);
        if (sc > 0) ss.push({ s: sc, r: { type: 'stop', id: f.properties.stopId, title: f.properties.name ?? f.properties.stopId, subtitle: `Stop ${f.properties.code ?? ''}`, lon: f.geometry.coordinates[0], lat: f.geometry.coordinates[1], layerId: 'transit:stops' } });
      }
      if (ss.length) byType.set('stop', ss.sort((a, b) => b.s - a.s).slice(0, 5).map((x) => x.r));
    }
    // Groups follow the server's relevance ranking (first appearance), then the canonical type order.
    const order = [...new Set([...remote.map((r) => r.type).filter((t) => byType.has(t)), ...TYPE_ORDER])];
    for (const type of order) {
      const list = byType.get(type);
      if (!list) continue;
      for (const r of list.slice(0, type === 'feature' ? 6 : 5)) out.push(ent(r, `${TYPE_LABEL[type]}s`));
    }
    out.push(...layerItems(t, 5));
    out.push(...places.map(placeItem));
    return out;
  }, [isCmd, cmdMatches, body, remote, places, catalog, routes, stops]);

  useEffect(() => setCursor(0), [q]);
  useEffect(() => {
    listRef.current?.querySelector('.omni-item.on')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const choose = (it: Item | undefined) => {
    if (!it) return;
    it.run();
    if (!it.keep) close();
    else inputRef.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(items.length - 1, c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(items[cursor]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      setQ(isCmd ? q.slice(1) : '>' + q);
    }
  };

  let lastGroup = '';
  return (
    <div className="omni-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="omni" role="dialog" aria-label="Omnibox">
        <div className="omni-input">
          <span className={`omni-mode ${isCmd ? 'cmd' : ''}`}>{isCmd ? 'CMD' : 'FIND'}</span>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search entities — vehicles, stops, routes, suburbs, incidents…   (type > for commands)"
            spellCheck={false}
          />
          {loading && <span className="spinner" />}
          <span className="kbd">ESC</span>
        </div>
        <div className="omni-list" ref={listRef}>
          {!items.length && (
            <div className="omni-empty">
              {body.trim() ? (loading ? 'Searching…' : 'No matches.') : (
                <>
                  <div>Search the ontology by name, id or code. Results open an entity dossier.</div>
                  <div className="omni-tips">
                    <span><b>&gt;</b> commands</span>
                    <span><b>Tab</b> toggle mode</span>
                    <span><b>↑↓</b> navigate</span>
                    <span><b>↵</b> open</span>
                  </div>
                </>
              )}
            </div>
          )}
          {items.map((it, i) => {
            const header = it.group !== lastGroup ? <div className="omni-group">{it.group}</div> : null;
            lastGroup = it.group;
            return (
              <div key={it.key}>
                {header}
                <div className={`omni-item ${i === cursor ? 'on' : ''}`} onMouseEnter={() => setCursor(i)} onMouseDown={(e) => (e.preventDefault(), choose(it))}>
                  <span className="omni-icon">{it.icon}</span>
                  <span className="omni-t">{it.title}</span>
                  {it.sub && <span className="omni-s">{it.sub}</span>}
                  {it.hint && <span className="omni-h mono">{it.hint}</span>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="omni-foot">
          <span>{isCmd ? `${items.length} commands` : `${items.length} results`}</span>
          <span className="grow" />
          <span className="dim">Selecting an entity opens its dossier and flies the map</span>
        </div>
      </div>
    </div>
  );
}
