import { useEffect, useMemo, useRef, useState } from 'react';
import { geocode, type NominatimResult } from '../api.ts';
import { scoreMatch, tokenize } from '../lib/search.ts';
import { useStore } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { entryColor } from '../map/layerManager.ts';
import { transitCtl } from '../map/transit.ts';
import { app, isActive, select, toggleLayer } from '../state/app.ts';
import { transit } from '../state/transit.ts';
import { Icon } from './Icon.tsx';
import { RouteBadge } from './RouteBadge.tsx';
import { setRouteFilter } from './TransitPanel.tsx';

type Result =
  | { t: 'layer'; id: string; title: string; sub: string; color: string; on: boolean }
  | { t: 'route'; id: string; short?: string; long?: string; color?: string; textColor?: string; mode?: string }
  | { t: 'stop'; id: string; name: string; code?: string; pos: [number, number] }
  | { t: 'vehicle'; id: string; label: string; sub: string; color?: string }
  | { t: 'place'; r: NominatimResult };

export function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [places, setPlaces] = useState<NominatimResult[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const catalog = useStore(app, (s) => s.catalog);
  const active = useStore(app, (s) => s.active);
  const routes = useStore(transit, (s) => s.routes);
  const stops = useStore(transit, (s) => s.stops);

  // "/" focuses search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, []);

  // geocode (debounced)
  useEffect(() => {
    const query = q.trim();
    if (query.length < 3) {
      setPlaces([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      setPlacesLoading(true);
      geocode(query, ctrl.signal)
        .then((r) => setPlaces(Array.isArray(r) ? r.slice(0, 5) : []))
        .catch(() => {})
        .finally(() => setPlacesLoading(false));
    }, 450);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q]);

  const results = useMemo<Result[]>(() => {
    const tokens = tokenize(q);
    if (!tokens.length) return [];
    const out: Result[] = [];
    const activeSet = new Set(active.map((a) => a.id));
    // vehicles by fleet number
    if (q.trim().length >= 2) {
      const ql = q.trim().toLowerCase();
      const vs = transitCtl
        .vehicleList()
        .filter((v) => v.id.toLowerCase() === ql || (v.label ?? '').toLowerCase() === ql)
        .slice(0, 3);
      for (const v of vs) out.push({ t: 'vehicle', id: v.id, label: v.label ?? v.id, sub: `${v.routeShortName ?? ''} ${v.headsign ? '→ ' + v.headsign : ''}`, color: v.routeColor });
    }
    if (routes) {
      const rs = routes
        .map((r) => ({
          r,
          s:
            (r.shortName?.toLowerCase() === q.trim().toLowerCase() ? 500 : 0) +
            scoreMatch({ primary: (r.shortName ?? '').toLowerCase(), secondary: (r.longName ?? '').toLowerCase() }, tokens),
        }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 5);
      for (const { r } of rs) out.push({ t: 'route', id: r.routeId, short: r.shortName, long: r.longName, color: r.color, textColor: r.textColor, mode: r.mode });
    }
    if (stops) {
      const ss: { s: number; f: (typeof stops.features)[number] }[] = [];
      for (const f of stops.features) {
        const p = f.properties;
        if (!p) continue;
        const s = scoreMatch({ primary: (p.name ?? '').toLowerCase(), secondary: `${p.code ?? ''} ${p.stopId}`.toLowerCase() }, tokens);
        if (s > 0) ss.push({ s, f });
      }
      ss.sort((a, b) => b.s - a.s);
      for (const { f } of ss.slice(0, 6))
        out.push({ t: 'stop', id: f.properties.stopId, name: f.properties.name ?? f.properties.stopId, code: f.properties.code, pos: f.geometry.coordinates as [number, number] });
    }
    const ls: { s: number; e: (typeof catalog)[number] }[] = [];
    for (const e of catalog) {
      const s = scoreMatch(
        { primary: e.title.toLowerCase(), secondary: `${e.id} ${e.theme} ${(e.tags ?? []).join(' ')}`.toLowerCase(), tertiary: (e.description ?? '').toLowerCase() },
        tokens,
      );
      if (s > 0) ls.push({ s: s - (/archive|superseded/i.test(e.theme) ? 40 : 0), e });
    }
    ls.sort((a, b) => b.s - a.s);
    for (const { e } of ls.slice(0, 7)) out.push({ t: 'layer', id: e.id, title: e.title, sub: e.theme, color: entryColor(e), on: activeSet.has(e.id) });
    for (const r of places) out.push({ t: 'place', r });
    return out;
  }, [q, routes, stops, catalog, active, places]);

  useEffect(() => setCursor(0), [q]);

  const choose = (r: Result) => {
    setOpen(false);
    inputRef.current?.blur();
    const map = mapCtl.map;
    switch (r.t) {
      case 'layer':
        if (!isActive(r.id)) toggleLayer(r.id, true);
        app.set({ leftTab: 'layers', leftOpen: true });
        break;
      case 'route':
        setRouteFilter(r.id);
        app.set({ leftTab: 'transit', leftOpen: true });
        break;
      case 'stop':
        map.flyTo({ center: r.pos, zoom: Math.max(map.getZoom(), 16.5) });
        if (!isActive('transit:stops')) toggleLayer('transit:stops', true);
        select({ type: 'stop', stopId: r.id, name: r.name, lngLat: r.pos });
        break;
      case 'vehicle':
        transitCtl.selectVehicle(r.id, true);
        break;
      case 'place': {
        const bb = r.r.boundingbox?.map(Number);
        if (bb && bb.every(Number.isFinite)) map.fitBounds([bb[2], bb[0], bb[3], bb[1]], { padding: 60, maxZoom: 17, duration: 1000 });
        else map.flyTo({ center: [Number(r.r.lon), Number(r.r.lat)], zoom: 16 });
        break;
      }
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => Math.min(results.length - 1, c + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === 'Enter') {
      const r = results[cursor];
      if (r) choose(r);
    } else if (e.key === 'Escape') {
      if (q) setQ('');
      else inputRef.current?.blur();
      setOpen(false);
    }
  };

  let lastGroup = '';
  const GROUP: Record<Result['t'], string> = { vehicle: 'Vehicles', route: 'Routes', stop: 'Stops & stations', layer: 'Layers', place: 'Places' };

  return (
    <div className="gsearch" ref={boxRef}>
      <Icon name="search" size={13} className="icon" />
      <input
        ref={inputRef}
        placeholder="Search layers, routes, stops, places…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => {
          setOpen(true);
          transitCtl.loadStops();
        }}
        onKeyDown={onKey}
        spellCheck={false}
      />
      <span className="kbd">/</span>
      {open && q.trim() && (
        <div className="gsearch-results">
          {results.length === 0 && <div className="gs-empty">{placesLoading ? 'Searching…' : 'No results.'}</div>}
          {results.map((r, i) => {
            const g = GROUP[r.t];
            const header = g !== lastGroup ? <div className="gs-group">{g}</div> : null;
            lastGroup = g;
            return (
              <div key={`${r.t}-${i}`}>
                {header}
                <div className={`gs-item ${i === cursor ? 'active' : ''}`} onMouseEnter={() => setCursor(i)} onMouseDown={(e) => (e.preventDefault(), choose(r))}>
                  <ResultBody r={r} />
                </div>
              </div>
            );
          })}
          {placesLoading && results.length > 0 && <div className="gs-empty">Searching places…</div>}
        </div>
      )}
    </div>
  );
}

function ResultBody({ r }: { r: Result }) {
  switch (r.t) {
    case 'layer':
      return (
        <>
          <span className="swatch" style={{ background: r.color }} />
          <span className="t">{r.title}</span>
          <span className="s">{r.on ? 'active' : r.sub}</span>
        </>
      );
    case 'route':
      return (
        <>
          <RouteBadge name={r.short} color={r.color} textColor={r.textColor} size="sm" />
          <span className="t">{r.long}</span>
          <span className="s">{r.mode}</span>
        </>
      );
    case 'stop':
      return (
        <>
          <span className="swatch" style={{ background: '#c9d4df', borderRadius: 5 }} />
          <span className="t">{r.name}</span>
          <span className="s mono">{r.code ?? r.id}</span>
        </>
      );
    case 'vehicle':
      return (
        <>
          <span className="swatch" style={{ background: r.color ?? '#22d3ee' }} />
          <span className="t mono">#{r.label}</span>
          <span className="s">{r.sub}</span>
        </>
      );
    case 'place':
      return (
        <>
          <Icon name="target" size={12} className="dim" />
          <span className="t">{r.r.display_name.split(',').slice(0, 2).join(',')}</span>
          <span className="s">{r.r.display_name.split(',').slice(2, 4).join(',')}</span>
        </>
      );
  }
}
