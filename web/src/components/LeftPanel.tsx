import { useStore } from '../lib/store.ts';
import { app, type LeftTab } from '../state/app.ts';
import { transit } from '../state/transit.ts';
import { fmtCompact } from '../lib/format.ts';
import { AlertsPanel } from './AlertsPanel.tsx';
import { CatalogPanel } from './CatalogPanel.tsx';
import { TransitPanel } from './TransitPanel.tsx';

export function LeftPanel() {
  const tab = useStore(app, (s) => s.leftTab);
  const open = useStore(app, (s) => s.leftOpen);
  const nLayers = useStore(app, (s) => s.catalog.length);
  const nActive = useStore(app, (s) => s.active.length);
  const nVeh = useStore(transit, (s) => s.counts.total);
  const nAlerts = useStore(transit, (s) => s.alerts?.length ?? 0);
  const T = (id: LeftTab, label: string, count: string, cls = '') => (
    <button className={`tab ${tab === id ? 'on' : ''}`} onClick={() => app.set({ leftTab: id })}>
      {label} <span className={`count ${cls}`}>{count}</span>
    </button>
  );
  return (
    <aside className={`panel left ${open ? '' : 'collapsed'}`}>
      {open && (
        <>
          <div className="tabs">
            {T('layers', 'Layers', nActive ? `${nActive}/${fmtCompact(nLayers)}` : fmtCompact(nLayers))}
            {T('transit', 'Transit', nVeh ? fmtCompact(nVeh) : '')}
            {T('alerts', 'Alerts', nAlerts ? String(nAlerts) : '', nAlerts ? 'alert' : '')}
          </div>
          {tab === 'layers' && <CatalogPanel />}
          {tab === 'transit' && <TransitPanel />}
          {tab === 'alerts' && <AlertsPanel />}
        </>
      )}
      <button className="collapse-btn" onClick={() => app.set({ leftOpen: !open })} title={open ? 'Collapse panel' : 'Expand panel'}>
        {open ? '◂' : '▸'}
      </button>
    </aside>
  );
}
