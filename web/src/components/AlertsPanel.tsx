import { useMemo, useState } from 'react';
import { useStore } from '../lib/store.ts';
import { fmtDateTime, toMs } from '../lib/time.ts';
import { transit } from '../state/transit.ts';
import type { TransitAlert } from '../types.ts';
import { setRouteFilter } from './TransitPanel.tsx';

const SEVERE = /NO_SERVICE|DETOUR|REDUCED_SERVICE|SIGNIFICANT_DELAYS/i;

export function AlertsPanel() {
  const alerts = useStore(transit, (s) => s.alerts);
  const err = useStore(transit, (s) => s.alertsError);
  const routes = useStore(transit, (s) => s.routes);
  const [q, setQ] = useState('');
  const routeName = useMemo(() => new Map((routes ?? []).map((r) => [r.routeId, r.shortName ?? r.routeId])), [routes]);
  const list = useMemo(() => {
    const ql = q.toLowerCase().trim();
    const arr = (alerts ?? []).filter((a) => !ql || `${a.header} ${a.description} ${(a.routeIds ?? []).map((r) => routeName.get(r) ?? r).join(' ')}`.toLowerCase().includes(ql));
    return arr.sort((a, b) => Number(SEVERE.test(b.effect ?? '')) - Number(SEVERE.test(a.effect ?? '')));
  }, [alerts, q, routeName]);

  return (
    <div className="panel-body">
      <div className="search-row">
        <input className="input" placeholder="Filter alerts…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="section-title">
        <span className="grow">Service alerts</span>
        <span className="mono">{alerts ? list.length : ''}</span>
      </div>
      <div className="catalog-list">
        {!alerts ? (
          <div className="empty">
            <span className="spinner" style={{ display: 'inline-block' }} /> Loading alerts…
          </div>
        ) : list.length === 0 ? (
          <div className="empty">{err ? `Alerts unavailable: ${err}` : 'No active service alerts.'}</div>
        ) : (
          list.map((a) => <AlertCard key={a.id} a={a} routeName={routeName} />)
        )}
      </div>
    </div>
  );
}

function AlertCard({ a, routeName }: { a: TransitAlert; routeName: Map<string, string> }) {
  const [open, setOpen] = useState(false);
  const severe = SEVERE.test(a.effect ?? '');
  const period = a.activePeriods?.[0];
  const start = toMs(period?.start);
  const end = toMs(period?.end);
  const desc = a.description ?? '';
  return (
    <div className="alert-card">
      <div className="hd">
        <span className={`tag ${severe ? 'red' : 'amber'}`}>{(a.effect ?? 'notice').replace(/_/g, ' ')}</span>
        <span className="t">{a.header ?? 'Service alert'}</span>
      </div>
      {desc && (
        <div className="desc" onClick={() => setOpen(!open)} style={{ cursor: desc.length > 220 ? 'pointer' : undefined }}>
          {open || desc.length <= 220 ? desc : desc.slice(0, 220) + '… (more)'}
        </div>
      )}
      <div className="meta">
        {a.cause && a.cause !== 'UNKNOWN_CAUSE' && <span className="tag">{a.cause.replace(/_/g, ' ')}</span>}
        {(a.routeIds ?? []).slice(0, 12).map((r) => (
          <span key={r} className="tag link" onClick={() => setRouteFilter(r)} title="Show route">
            {routeName.get(r) ?? r}
          </span>
        ))}
        {(a.routeIds?.length ?? 0) > 12 && <span className="dim mono">+{a.routeIds!.length - 12}</span>}
        {(start || end) && (
          <span className="dim mono" style={{ fontSize: 10 }}>
            {start ? fmtDateTime(start) : '…'} → {end ? fmtDateTime(end) : 'ongoing'}
          </span>
        )}
        {a.url && (
          <a href={a.url} target="_blank" rel="noreferrer" style={{ fontSize: 10.5 }}>
            details ↗
          </a>
        )}
      </div>
    </div>
  );
}
