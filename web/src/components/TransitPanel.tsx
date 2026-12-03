import { useCallback, useDeferredValue, useMemo, useState } from 'react';
import { fmtCompact, fmtNum } from '../lib/format.ts';
import { scoreMatch, tokenize } from '../lib/search.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, fmtDuration } from '../lib/time.ts';
import { MODE_COLORS } from '../map/icons.ts';
import { app, isActive, toggleLayer } from '../state/app.ts';
import { transit } from '../state/transit.ts';
import type { RouteInfo, TransitMode } from '../types.ts';
import { Icon } from './Icon.tsx';
import { MODE_LABEL, RouteBadge } from './RouteBadge.tsx';
import { useNow } from './useNow.ts';
import { VirtualList } from './VirtualList.tsx';

const MODES: TransitMode[] = ['bus', 'rail', 'ferry', 'tram'];

export function setRouteFilter(routeId: string | null) {
  app.set({ transitRoute: routeId });
  if (routeId && !isActive('transit:vehicles')) toggleLayer('transit:vehicles', true);
}

export function TransitPanel() {
  const counts = useStore(transit, (s) => s.counts);
  const vstate = useStore(transit, (s) => s.vehiclesState);
  const verr = useStore(transit, (s) => s.vehiclesError);
  const lastPoll = useStore(transit, (s) => s.lastPoll);
  const feedTs = useStore(transit, (s) => s.feedTimestamp);
  const stats = useStore(transit, (s) => s.stats);
  const routes = useStore(transit, (s) => s.routes);
  const routesError = useStore(transit, (s) => s.routesError);
  const shown = useStore(transit, (s) => s.shown);
  const modes = useStore(app, (s) => s.transitModes);
  const routeFilter = useStore(app, (s) => s.transitRoute);
  const vehOn = useStore(app, (s) => s.active.some((a) => a.id === 'transit:vehicles'));
  const [q, setQ] = useState('');
  const dq = useDeferredValue(q);
  const now = useNow(5000);

  const list = useMemo(() => {
    const tokens = tokenize(dq);
    const out: { r: RouteInfo; s: number }[] = [];
    for (const r of routes ?? []) {
      if (!modes[r.mode] && r.mode in modes) continue;
      const s = scoreMatch(
        { primary: (r.shortName ?? '').toLowerCase(), secondary: (r.longName ?? '').toLowerCase() + ' ' + r.routeId.toLowerCase() },
        tokens,
      );
      if (s) out.push({ r, s });
    }
    if (tokens.length) out.sort((a, b) => b.s - a.s);
    else out.sort((a, b) => (b.r.vehicleCount ?? 0) - (a.r.vehicleCount ?? 0) || naturalCmp(a.r.shortName ?? '', b.r.shortName ?? ''));
    return out.map((x) => x.r);
  }, [routes, dq, modes]);

  const selRoute = routes?.find((r) => r.routeId === routeFilter);
  const onTime = stats?.onTimePct;
  const render = useCallback(
    (r: RouteInfo) => (
      <div className={`route-li ${r.routeId === routeFilter ? 'on' : ''}`} onClick={() => setRouteFilter(r.routeId === routeFilter ? null : r.routeId)} title={r.longName}>
        <RouteBadge name={r.shortName} color={r.color} textColor={r.textColor} mode={r.mode} size="sm" />
        <span className="ln">{r.longName}</span>
        <span className="vc">{r.vehicleCount ? `${r.vehicleCount} live` : ''}</span>
      </div>
    ),
    [routeFilter],
  );

  return (
    <div className="panel-body">
      <div className="section-title">
        <span className={`live-dot ${vstate === 'ready' ? '' : vstate === 'error' ? 'bad' : 'off'}`} />
        <span className="grow">Live fleet {vehOn ? '' : '(layer off)'}</span>
        <span className="mono" title="Last poll">
          {lastPoll ? fmtAgo(lastPoll, now) : vstate === 'error' ? 'error' : '—'}
        </span>
        {!vehOn && (
          <button className="btn" onClick={() => toggleLayer('transit:vehicles', true)}>
            Enable
          </button>
        )}
      </div>
      {vstate === 'error' && <div className="empty" style={{ padding: '4px 12px 8px', textAlign: 'left', color: 'var(--red)' }}>{verr}</div>}
      <div className="mode-grid">
        {MODES.map((m) => (
          <button
            key={m}
            className={`mode-btn ${modes[m] ? '' : 'off'}`}
            onClick={() => app.set({ transitModes: { ...modes, [m]: !modes[m] } })}
            title={`Toggle ${MODE_LABEL[m]}`}
          >
            <span className="lbl">
              <span className="swatch" style={{ background: MODE_COLORS[m], borderRadius: m === 'bus' ? 5 : 2 }} />
              {MODE_LABEL[m]}
            </span>
            <span className="val">{fmtNum(counts[m])}</span>
          </button>
        ))}
      </div>
      <div className="stat-row">
        <div className="kv">
          <div className="k">Shown</div>
          <div className="v" title={`${fmtNum(shown)} of ${fmtNum(counts.total)} vehicles shown`}>
            {fmtNum(shown)}
            {shown !== counts.total && <span className="dim">/{fmtCompact(counts.total)}</span>}
          </div>
        </div>
        <div className="kv">
          <div className="k">On time</div>
          <div className={`v ${onTime == null ? '' : onTime >= 85 ? 'd-ontime' : onTime >= 70 ? 'd-late' : 'd-verylate'}`}>
            {onTime == null ? '—' : `${onTime.toFixed(1)}%`}
          </div>
        </div>
        <div className="kv">
          <div className="k">Avg delay</div>
          <div className="v">{stats?.avgDelaySeconds == null ? '—' : fmtDuration(stats.avgDelaySeconds)}</div>
        </div>
        <div className="kv">
          <div className="k">Feed</div>
          <div className="v" title="GTFS-RT feed timestamp">
            {feedTs || stats?.feedTimestamp ? fmtAgo((feedTs ?? stats!.feedTimestamp!) * 1000, now) : '—'}
          </div>
        </div>
      </div>
      {selRoute || routeFilter ? (
        <div className="filter-banner" style={{ marginTop: 8 }}>
          <RouteBadge name={selRoute?.shortName ?? routeFilter!} color={selRoute?.color} textColor={selRoute?.textColor} mode={selRoute?.mode} size="sm" />
          <span className="grow">{selRoute?.longName ?? 'Route filter'}</span>
          <button className="icon-btn" title="Clear route filter" onClick={() => setRouteFilter(null)}>
            <Icon name="close" size={11} />
          </button>
        </div>
      ) : null}
      <div className="search-row" style={{ paddingTop: selRoute ? 0 : 10 }}>
        <input className="input" placeholder="Filter routes — number or name…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="section-title">
        <span className="grow">Routes</span>
        <span className="mono">{routes ? fmtNum(list.length) : ''}</span>
      </div>
      {!routes ? (
        <div className="empty">
          <span className="spinner" style={{ display: 'inline-block' }} /> Loading routes…
        </div>
      ) : list.length === 0 ? (
        <div className="empty">{routesError ? `Routes unavailable: ${routesError}` : 'No routes match.'}</div>
      ) : (
        <VirtualList className="catalog-list" items={list} height={() => 36} getKey={(r) => r.routeId} render={render} resetKey={dq} />
      )}
    </div>
  );
}

function naturalCmp(a: string, b: string) {
  return a.localeCompare(b, undefined, { numeric: true });
}
