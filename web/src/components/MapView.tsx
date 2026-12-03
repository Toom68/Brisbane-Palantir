import { useEffect, useRef } from 'react';
import { MapHud } from '../apps/MapHud.tsx';
import { useStore } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { drawTool } from '../map/draw.ts';
import { layerManager } from '../map/layerManager.ts';
import { overlays } from '../map/overlays.ts';
import { transitCtl } from '../map/transit.ts';
import { app } from '../state/app.ts';
import type { ViewState } from '../state/persist.ts';
import { ui } from '../state/ui.ts';
import { MapToolbar } from './MapToolbar.tsx';

let initialised = false;

export function MapView({ view }: { view: ViewState }) {
  const ref = useRef<HTMLDivElement>(null);
  const ready = useStore(app, (s) => s.mapReady);
  useEffect(() => {
    if (initialised || !ref.current) return;
    initialised = true;
    mapCtl.init(ref.current, view);
    mapCtl.contextHandler = (x, y, lngLat) => ui.set({ contextMenu: { x, y, lngLat } });
    layerManager.init();
    transitCtl.init();
    overlays.init();
    drawTool.init();
  }, [view]);
  return (
    <div className="map-wrap">
      <div ref={ref} className="map" />
      {!ready && <div className="map-loading">INITIALISING GEOSPATIAL VIEW…</div>}
      <MapHud />
      <MapToolbar />
    </div>
  );
}
