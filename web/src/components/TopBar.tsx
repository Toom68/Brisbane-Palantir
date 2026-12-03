import { useMemo } from 'react';
import { fmtNum } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { fmtDate, fmtHMS } from '../lib/time.ts';
import { findFeed, kpi } from '../state/kpi.ts';
import { transit } from '../state/transit.ts';
import { GlobalSearch } from './GlobalSearch.tsx';
import { LogoMark } from './Icon.tsx';
import { useNow } from './useNow.ts';

export function TopBar() {
  return (
    <header className="topbar">
      <div className="brand">
        <LogoMark />
        <span className="brand-name">
          Brisbane <b>Palantir</b>
        </span>
        <span className="brand-sub">OPS CONSOLE</span>
      </div>
      <GlobalSearch />
      <Kpis />
      <Clock />
    </header>
  );
}

function Clock() {
  const now = useNow(1000);
  return (
    <div className="clock" title="Brisbane time (AEST, UTC+10)">
      <div className="clock-time">{fmtHMS(now)}</div>
      <div className="clock-date">{fmtDate(now)} · AEST</div>
    </div>
  );
}

function Kpis() {
  const counts = useStore(transit, (s) => s.counts);
  const stats = useStore(transit, (s) => s.stats);
  const alerts = useStore(transit, (s) => s.alerts);
  const feeds = useStore(kpi, (s) => s.feeds);
  const vstate = useStore(transit, (s) => s.vehiclesState);

  const derived = useMemo(() => {
    const sum = (re: RegExp) => {
      const list = findFeed(feeds, re);
      return list.length ? list.reduce((n, f) => n + (f.count ?? 0), 0) : null;
    };
    const ok = feeds?.filter((f) => f.ok !== false).length ?? 0;
    return {
      // Traffic incidents = all QLDTraffic event feeds except cameras, roadworks and special events.
      incidents: sum(/traffic-(?!cameras|roadworks|special)|incident|crash/i),
      roadworks: sum(/roadwork/i),
      aircraft: sum(/aircraft|adsb|flight/i),
      fires: sum(/bushfire/i),
      outages: sum(/power-outages$|outages-unplanned/i),
      feedsOk: ok,
      feedsTotal: feeds?.length ?? 0,
    };
  }, [feeds]);

  const total = counts.total || stats?.vehicles?.total || 0;
  const onTime = stats?.onTimePct;
  return (
    <div className="kpis">
      <K label="Vehicles tracked">
        <span className={vstate === 'error' ? 'bad' : ''}>{vstate === 'error' ? 'OFFLINE' : fmtNum(total)}</span>
        {total > 0 && (
          <small>
            {fmtNum(counts.bus || stats?.vehicles?.bus)}B · {fmtNum(counts.rail || stats?.vehicles?.rail)}R · {fmtNum(counts.ferry || stats?.vehicles?.ferry)}F
            {counts.tram || stats?.vehicles?.tram ? ` · ${fmtNum(counts.tram || stats?.vehicles?.tram)}T` : ''}
          </small>
        )}
      </K>
      <K label="On-time">
        <span className={onTime == null ? '' : onTime >= 85 ? 'good' : onTime >= 70 ? 'warn' : 'bad'}>{onTime == null ? '—' : `${onTime.toFixed(1)}%`}</span>
      </K>
      <K label="Svc alerts">
        <span className={alerts?.length ? 'warn' : ''}>{alerts ? fmtNum(alerts.length) : '—'}</span>
      </K>
      <K label="Incidents">
        <span className={derived.incidents ? 'warn' : ''}>{derived.incidents == null ? '—' : fmtNum(derived.incidents)}</span>
        {derived.roadworks != null && <small>{fmtNum(derived.roadworks)} roadworks</small>}
      </K>
      <K label="Aircraft">{derived.aircraft == null ? '—' : fmtNum(derived.aircraft)}</K>
      {derived.fires != null && (
        <K label="Fires">
          <span className={derived.fires ? 'bad' : ''}>{fmtNum(derived.fires)}</span>
        </K>
      )}
      {derived.outages != null && <K label="Outages">{fmtNum(derived.outages)}</K>}
      <K label="Feed health">
        {feeds ? (
          <span className={derived.feedsOk === derived.feedsTotal ? 'good' : derived.feedsOk / Math.max(1, derived.feedsTotal) > 0.7 ? 'warn' : 'bad'}>
            {derived.feedsOk}/{derived.feedsTotal}
          </span>
        ) : (
          '—'
        )}
      </K>
    </div>
  );
}

function K({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="kpi">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{children}</div>
    </div>
  );
}
