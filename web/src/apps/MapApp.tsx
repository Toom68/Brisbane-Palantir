import { ActiveLayers } from '../components/ActiveLayers.tsx';
import { AlertsPanel } from '../components/AlertsPanel.tsx';
import { EntityIcon } from '../components/EntityIcon.tsx';
import { TransitPanel } from '../components/TransitPanel.tsx';
import { fmtCompact } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { aois, removeAoi, updateAoi } from '../state/aoi.ts';
import { app, setView, type LeftTab } from '../state/app.ts';
import { cases } from '../state/cases.ts';
import { fusion } from '../state/fusion.ts';
import { openAoi } from '../state/nav.ts';
import { transit } from '../state/transit.ts';
import { removeMarker, setOverlay, ui, type DrawMode } from '../state/ui.ts';

export function MapPanel() {
  const tab = useStore(app, (s) => s.leftTab);
  const nVeh = useStore(transit, (s) => s.counts.total);
  const nAlerts = useStore(transit, (s) => s.alerts?.length ?? 0);
  const nActive = useStore(app, (s) => s.active.length);
  const T = (id: LeftTab, label: string, count: string, cls = '') => (
    <button className={`tab ${tab === id ? 'on' : ''}`} onClick={() => app.set({ leftTab: id })}>
      {label} <span className={`count ${cls}`}>{count}</span>
    </button>
  );
  return (
    <>
      <div className="tabs">
        {T('ops', 'Ops', nActive ? String(nActive) : '')}
        {T('transit', 'Transit', nVeh ? fmtCompact(nVeh) : '')}
        {T('alerts', 'Alerts', nAlerts ? String(nAlerts) : '', nAlerts ? 'alert' : '')}
      </div>
      {tab === 'ops' && <OpsPanel />}
      {tab === 'transit' && <TransitPanel />}
      {tab === 'alerts' && <AlertsPanel />}
    </>
  );
}

function OpsPanel() {
  const draw = useStore(ui, (s) => s.draw);
  const overlays = useStore(ui, (s) => s.overlays);
  const markers = useStore(ui, (s) => s.markers);
  const list = useStore(aois, (s) => s.list);
  const evOn = useStore(fusion, (s) => s.showOnMap);
  const caseOn = useStore(cases, (s) => s.showOnMap);
  const caseName = useStore(cases, (s) => s.cases.find((c) => c.id === s.activeId)?.name);
  const active = useStore(app, (s) => s.active.length);
  const D = (m: NonNullable<DrawMode>, label: string) => (
    <button className={`btn ${draw === m ? 'on' : ''}`} onClick={() => ui.set({ draw: draw === m ? null : m })} title={`Draw ${label} AOI`}>
      {label}
    </button>
  );
  const O = (on: boolean, label: string, fn: () => void, title?: string) => (
    <button className={`btn ${on ? 'on' : ''}`} onClick={fn} title={title}>
      {label}
    </button>
  );
  return (
    <div className="panel-body scroll">
      <div className="section-title">
        <span className="grow">Area of interest</span>
      </div>
      <div className="btn-row">
        {D('rect', 'Rectangle')}
        {D('polygon', 'Polygon')}
        {D('circle', 'Radius')}
      </div>
      <div className="hint">Right-click the map for “What's here?” and quick area analysis.</div>
      {list.length > 0 && (
        <div className="aoi-list">
          {list.map((a) => (
            <div key={a.id} className="aoi-li">
              <EntityIcon type="aoi" size={13} color={a.watch ? '#f59e0b' : '#3d8bfd'} />
              <span className="aoi-n" onClick={() => openAoi(a)} title="Open AOI report">
                {a.name}
              </span>
              <span className="dim mono">{a.shape}</span>
              <button className={`icon-btn ${a.watch ? 'on-amber' : ''}`} onClick={() => updateAoi(a.id, { watch: !a.watch })} title={a.watch ? 'Stop watching' : 'Watch for new events'}>
                ◉
              </button>
              <button className="icon-btn" onClick={() => removeAoi(a.id)} title="Delete AOI">
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="section-title">
        <span className="grow">Overlays</span>
      </div>
      <div className="btn-row wrap">
        {O(evOn && overlays.events, 'Events', () => {
          fusion.set({ showOnMap: !(evOn && overlays.events) });
          setOverlay('events', true);
        })}
        {O(overlays.rings, 'Range rings', () => setOverlay('rings', !overlays.rings))}
        {O(overlays.grid, 'Grid', () => setOverlay('grid', !overlays.grid))}
        {O(overlays.hud, 'HUD', () => setOverlay('hud', !overlays.hud))}
        {O(caseOn, 'Case entities', () => cases.set({ showOnMap: !caseOn }), caseName ? `Show entities of “${caseName}”` : 'No active investigation')}
      </div>
      {markers.length > 0 && (
        <>
          <div className="section-title">
            <span className="grow">Markers</span>
            <span className="mono">{markers.length}</span>
          </div>
          <div className="aoi-list">
            {markers.map((m) => (
              <div key={m.id} className="aoi-li">
                <EntityIcon type="marker" size={13} color="#f59e0b" />
                <span className="aoi-n" onClick={() => mapCtl.map.flyTo({ center: [m.lon, m.lat], zoom: Math.max(mapCtl.map.getZoom(), 15) })}>
                  {m.label}
                </span>
                <span className="dim mono">
                  {m.lat.toFixed(4)}, {m.lon.toFixed(4)}
                </span>
                <button className="icon-btn" onClick={() => removeMarker(m.id)} title="Remove marker">
                  ×
                </button>
              </div>
            ))}
          </div>
        </>
      )}
      <ActiveLayers />
      <div className="btn-row" style={{ padding: '8px 12px 14px' }}>
        <button className="btn" onClick={() => setView('data')}>
          + Add data layers {active ? '' : '(catalog)'}
        </button>
      </div>
    </div>
  );
}
