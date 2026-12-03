import { memo, useCallback, useDeferredValue, useMemo, useState } from 'react';
import { fmtCompact, fmtNum } from '../lib/format.ts';
import { scoreMatch, tokenize, type Haystack } from '../lib/search.ts';
import { useStore } from '../lib/store.ts';
import { entryColor } from '../map/layerManager.ts';
import { app, toggleLayer } from '../state/app.ts';
import type { CatalogEntry } from '../types.ts';
import { ActiveLayers } from './ActiveLayers.tsx';
import { Icon } from './Icon.tsx';
import { LayerStatusBadge } from './LayerStatus.tsx';
import { VirtualList } from './VirtualList.tsx';

const PROVIDER_LABEL: Record<string, string> = { bcc: 'BCC', qld: 'QLD Gov', feeds: 'Live feeds', transit: 'TransLink' };
const KIND_LABEL: Record<string, string> = { 'static-geo': 'Static', 'remote-geo': 'Remote', live: 'Live', table: 'Table' };
const KIND_CLASS: Record<string, string> = { 'static-geo': '', 'remote-geo': 'remote', live: 'live', table: 'table' };

const isArchive = (theme: string) => /archive|superseded/i.test(theme);

type Row = { t: 'g'; theme: string; count: number; activeCount: number; open: boolean } | { t: 'i'; e: CatalogEntry };

const rowHeight = (r: Row) => (r.t === 'g' ? 28 : 44);
const rowKey = (r: Row) => (r.t === 'g' ? 'g:' + r.theme : r.e.id);

export function CatalogPanel() {
  const catalog = useStore(app, (s) => s.catalog);
  const catalogState = useStore(app, (s) => s.catalogState);
  const catalogError = useStore(app, (s) => s.catalogError);
  const active = useStore(app, (s) => s.active);
  const [q, setQ] = useState('');
  const dq = useDeferredValue(q);
  const [providers, setProviders] = useState<Set<string>>(new Set());
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  const [collapsed, setCollapsed] = useState<Set<string> | null>(null);
  const [searchCollapsed, setSearchCollapsed] = useState<Set<string>>(new Set());

  const index = useMemo(
    () =>
      catalog.map((e) => ({
        e,
        h: {
          primary: (e.title ?? '').toLowerCase(),
          secondary: [e.id, e.theme, e.source, e.provider, ...(e.tags ?? [])].join(' ').toLowerCase(),
          tertiary: (e.description ?? '').toLowerCase(),
        } as Haystack,
      })),
    [catalog],
  );

  const providerCounts = useMemo(() => countBy(catalog, (e) => e.provider), [catalog]);
  const kindCounts = useMemo(() => countBy(catalog, (e) => e.kind), [catalog]);

  const activeSet = useMemo(() => new Set(active.map((a) => a.id)), [active]);

  // default-collapse archive groups once catalog arrives
  const collapsedSet = useMemo(() => {
    if (collapsed) return collapsed;
    return new Set(catalog.map((e) => e.theme).filter((t) => t && isArchive(t)));
  }, [collapsed, catalog]);

  const searching = dq.trim().length > 0;

  const rows = useMemo<Row[]>(() => {
    const tokens = tokenize(dq);
    const groups = new Map<string, { items: { e: CatalogEntry; s: number }[]; prio: number }>();
    for (const { e, h } of index) {
      if (providers.size && !providers.has(e.provider)) continue;
      if (kinds.size && !kinds.has(e.kind)) continue;
      const s = scoreMatch(h, tokens);
      if (!s) continue;
      const theme = e.theme || 'Uncategorised';
      let g = groups.get(theme);
      if (!g) {
        g = { items: [], prio: 50 };
        groups.set(theme, g);
      }
      const p = e.provider === 'transit' ? 0 : e.provider === 'feeds' ? 10 : isArchive(theme) ? 100 : 50;
      g.prio = Math.min(g.prio, p);
      if (isArchive(theme)) g.prio = 100;
      g.items.push({ e, s });
    }
    const themes = [...groups.entries()].sort((a, b) => a[1].prio - b[1].prio || a[0].localeCompare(b[0]));
    const out: Row[] = [];
    for (const [theme, g] of themes) {
      const open = searching ? !searchCollapsed.has(theme) : !collapsedSet.has(theme);
      const activeCount = g.items.reduce((n, x) => n + (activeSet.has(x.e.id) ? 1 : 0), 0);
      out.push({ t: 'g', theme, count: g.items.length, activeCount, open });
      if (!open) continue;
      if (searching) g.items.sort((a, b) => b.s - a.s);
      else g.items.sort((a, b) => a.e.title.localeCompare(b.e.title));
      for (const x of g.items) out.push({ t: 'i', e: x.e });
    }
    return out;
  }, [index, dq, providers, kinds, collapsedSet, searchCollapsed, searching, activeSet]);

  const matchCount = useMemo(() => rows.reduce((n, r) => n + (r.t === 'g' ? r.count : 0), 0), [rows]);

  const toggleGroup = useCallback(
    (theme: string) => {
      if (searching) {
        setSearchCollapsed((s) => toggled(s, theme));
      } else setCollapsed(toggled(collapsedSet, theme));
    },
    [searching, collapsedSet],
  );

  const render = useCallback(
    (r: Row) =>
      r.t === 'g' ? (
        <div className={`grp ${r.open ? 'open' : ''}`} onClick={() => toggleGroup(r.theme)} title={r.theme}>
          <span className="caret">▸</span>
          <span className="name">{r.theme}</span>
          <span className="n">
            {r.activeCount > 0 && <b>{r.activeCount} on · </b>}
            {fmtNum(r.count)}
          </span>
        </div>
      ) : (
        <CatalogItem e={r.e} on={activeSet.has(r.e.id)} />
      ),
    [toggleGroup, activeSet],
  );

  return (
    <div className="panel-body">
      <ActiveLayers />
      <div className="search-row">
        <input
          className="input"
          placeholder={`Search ${fmtNum(catalog.length)} layers — title, tag, id…`}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSearchCollapsed(new Set());
          }}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          data-catalog-search
        />
        {q && (
          <button className="icon-btn clear" onClick={() => setQ('')} title="Clear">
            <Icon name="close" size={11} />
          </button>
        )}
      </div>
      <div className="chips">
        {Object.entries(providerCounts).map(([p, n]) => (
          <button key={p} className={`chip ${providers.has(p) ? 'on' : ''}`} onClick={() => setProviders(toggled(providers, p))}>
            {PROVIDER_LABEL[p] ?? p} <span className="n">{fmtCompact(n)}</span>
          </button>
        ))}
        <span className="chip-sep" />
        {Object.entries(kindCounts).map(([k, n]) => (
          <button key={k} className={`chip ${kinds.has(k) ? 'on' : ''}`} onClick={() => setKinds(toggled(kinds, k))}>
            {KIND_LABEL[k] ?? k} <span className="n">{fmtCompact(n)}</span>
          </button>
        ))}
      </div>
      <div className="section-title">
        <span className="grow">Catalog</span>
        <span className="mono">
          {searching || providers.size || kinds.size ? `${fmtNum(matchCount)} / ` : ''}
          {fmtNum(catalog.length)}
        </span>
        {!searching && (
          <button className="icon-btn" title="Expand / collapse all" onClick={() => setCollapsed(collapsedSet.size ? new Set() : new Set(catalog.map((e) => e.theme)))}>
            <Icon name={collapsedSet.size ? 'down' : 'up'} size={12} />
          </button>
        )}
      </div>
      {catalogState === 'loading' && !catalog.length ? (
        <div className="empty">
          <span className="spinner" style={{ display: 'inline-block' }} /> Loading catalog…
        </div>
      ) : rows.length === 0 ? (
        <div className="empty">
          {catalogState === 'error' ? `Catalog unavailable: ${catalogError}` : searching ? `No layers match “${dq}”.` : 'No layers.'}
        </div>
      ) : (
        <VirtualList className="catalog-list" items={rows} height={rowHeight} getKey={rowKey} render={render} resetKey={dq + [...providers, ...kinds].join()} />
      )}
    </div>
  );
}

const CatalogItem = memo(function CatalogItem({ e, on }: { e: CatalogEntry; on: boolean }) {
  const color = entryColor(e);
  return (
    <div
      className={`item ${on ? 'on' : ''}`}
      style={{ ['--sw' as string]: color }}
      onClick={() => toggleLayer(e.id)}
      title={[e.title, e.description].filter(Boolean).join('\n\n')}
    >
      {e.kind === 'table' ? <Icon name="table" size={13} className="dim" /> : <span className="check" />}
      <div className="body">
        <div className="title">{e.title}</div>
        <div className="meta">
          <span className={`kind ${KIND_CLASS[e.kind] ?? ''}`}>{KIND_LABEL[e.kind] ?? e.kind}</span>
          {e.geometry && e.geometry !== 'none' && <span>{e.geometry}</span>}
          {e.featureCount != null && <span className="mono">{fmtCompact(e.featureCount)}</span>}
          <span className="src">{e.source}</span>
        </div>
      </div>
      {on && <LayerStatusBadge id={e.id} compact />}
    </div>
  );
});

function countBy<T>(list: T[], key: (t: T) => string) {
  const out: Record<string, number> = {};
  for (const x of list) {
    const k = key(x);
    out[k] = (out[k] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
}

function toggled<T>(s: Set<T>, v: T) {
  const n = new Set(s);
  if (n.has(v)) n.delete(v);
  else n.add(v);
  return n;
}
