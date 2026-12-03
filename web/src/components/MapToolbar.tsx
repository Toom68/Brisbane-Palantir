import { useStore } from '../lib/store.ts';
import { BASEMAPS } from '../map/basemaps.ts';
import { mapCtl } from '../map/controller.ts';
import { app } from '../state/app.ts';
import { Icon } from './Icon.tsx';

export function MapToolbar() {
  const basemap = useStore(app, (s) => s.basemap);
  const b3d = useStore(app, (s) => s.buildings3d);
  const following = useStore(app, (s) => s.following);
  const selVehicle = useStore(app, (s) => s.selection?.type === 'vehicle');
  const status = useStore(app, (s) => s.status);
  const zoomHidden = Object.entries(status).filter(([id, st]) => st.state === 'zoom' && id !== 'transit:stops');
  const minZ = zoomHidden.reduce((z, [, st]) => Math.min(z, st.minZoom ?? 99), 99);
  return (
    <>
      <div className="map-toolbar">
        <div className="seg">
          {BASEMAPS.map((b) => (
            <button key={b.id} className={basemap === b.id ? 'on' : ''} onClick={() => app.set({ basemap: b.id })}>
              {b.label}
            </button>
          ))}
        </div>
        <div className="seg">
          <button className={b3d ? 'on' : ''} onClick={() => app.set({ buildings3d: !b3d })} title="3D buildings (extrusions from OpenStreetMap)">
            3D
          </button>
          <button
            onClick={() => {
              const m = mapCtl.map;
              m.easeTo({ pitch: m.getPitch() > 5 ? 0 : 55, duration: 600 });
            }}
            title="Toggle pitch"
          >
            Tilt
          </button>
          <button onClick={() => mapCtl.map.easeTo({ bearing: 0, pitch: 0, duration: 600 })} title="Reset north & pitch">
            N↑
          </button>
          <button onClick={() => mapCtl.map.flyTo({ center: [153.025, -27.47], zoom: 11.5, bearing: 0, pitch: b3d ? 50 : 0 })} title="Recentre on Brisbane CBD">
            CBD
          </button>
        </div>
      </div>
      {zoomHidden.length > 0 && (
        <button className="zoom-hint" onClick={() => mapCtl.map.easeTo({ zoom: minZ + 0.1 })} title={zoomHidden.map(([id]) => id).join('\n')}>
          {zoomHidden.length} layer{zoomHidden.length > 1 ? 's' : ''} hidden at this scale — zoom in to ≥ {minZ} to view
        </button>
      )}
      {following && selVehicle && (
        <div className="follow-pill">
          <Icon name="follow" size={12} /> Tracking vehicle
          <button className="icon-btn" title="Stop following" onClick={() => app.set({ following: false })}>
            <Icon name="close" size={10} />
          </button>
        </div>
      )}
    </>
  );
}
