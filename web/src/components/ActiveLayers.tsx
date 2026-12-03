import { memo } from 'react';
import { useStore } from '../lib/store.ts';
import { entryColor, layerManager } from '../map/layerManager.ts';
import { app, clearActive, moveActive, openTable, toggleLayer, updateActive, type ActiveLayer } from '../state/app.ts';
import { CUSTOM_LAYERS } from '../state/catalog.ts';
import { Icon } from './Icon.tsx';
import { LayerStatusBadge } from './LayerStatus.tsx';

export function ActiveLayers() {
  const active = useStore(app, (s) => s.active);
  if (!active.length) return null;
  return (
    <>
      <div className="section-title">
        <span className="grow">Active layers</span>
        <span className="mono">{active.length}</span>
        <button className="icon-btn" title="Remove all" onClick={clearActive}>
          <Icon name="trash" size={12} />
        </button>
      </div>
      <div className="active-box">
        {active.map((a, i) => (
          <ActiveRow key={a.id} a={a} first={i === 0} last={i === active.length - 1} />
        ))}
      </div>
    </>
  );
}

const ActiveRow = memo(function ActiveRow({ a, first, last }: { a: ActiveLayer; first: boolean; last: boolean }) {
  const entry = useStore(app, (s) => s.catalogById.get(a.id));
  const status = useStore(app, (s) => s.status[a.id]);
  const color = a.id === 'transit:vehicles' ? '#22d3ee' : a.id === 'transit:stops' ? '#c9d4df' : entry ? entryColor(entry) : '#5b6876';
  const custom = CUSTOM_LAYERS.has(a.id);
  const hasData = status?.state === 'ready' && !custom && entry?.kind !== 'remote-geo' && !entry?.raster;
  return (
    <div className={`al ${a.visible ? '' : 'hidden'}`}>
      <div className="al-head">
        <span className="swatch" style={{ background: color }} />
        <span className="title" title={entry?.description ?? a.id}>
          {entry?.title ?? a.id}
        </span>
        <button className="icon-btn" title={a.visible ? 'Hide' : 'Show'} onClick={() => updateActive(a.id, { visible: !a.visible })}>
          <Icon name={a.visible ? 'eye' : 'eyeOff'} size={13} />
        </button>
        <button className="icon-btn" title="Zoom to extent" disabled={!hasData} onClick={() => layerManager.zoomTo(a.id)}>
          <Icon name="target" size={13} />
        </button>
        <button
          className="icon-btn"
          title="View as table"
          disabled={!hasData && !entry?.recordsUrl}
          onClick={() => openTable(a.id, hasData ? 'features' : 'records')}
        >
          <Icon name="table" size={13} />
        </button>
        <button className="icon-btn" title="Remove" onClick={() => toggleLayer(a.id, false)}>
          <Icon name="close" size={11} />
        </button>
      </div>
      <div className="al-row">
        <input
          type="range"
          className="opacity"
          min={0}
          max={100}
          value={Math.round(a.opacity * 100)}
          onChange={(e) => updateActive(a.id, { opacity: Number(e.target.value) / 100 })}
          title="Opacity"
        />
        <span className="op-val">{Math.round(a.opacity * 100)}%</span>
        <button className="icon-btn" title="Move up" disabled={first} onClick={() => moveActive(a.id, -1)}>
          <Icon name="up" size={11} />
        </button>
        <button className="icon-btn" title="Move down" disabled={last} onClick={() => moveActive(a.id, 1)}>
          <Icon name="down" size={11} />
        </button>
        <LayerStatusBadge id={a.id} />
      </div>
    </div>
  );
});
