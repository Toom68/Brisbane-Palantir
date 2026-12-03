import { useEffect, useRef } from 'react';
import { useStore } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { layerManager } from '../map/layerManager.ts';
import { transitCtl } from '../map/transit.ts';
import { app } from '../state/app.ts';
import type { ViewState } from '../state/persist.ts';
import { MapToolbar } from './MapToolbar.tsx';

let initialised = false;

export function MapView({ view }: { view: ViewState }) {
  const ref = useRef<HTMLDivElement>(null);
  const ready = useStore(app, (s) => s.mapReady);
  useEffect(() => {
    if (initialised || !ref.current) return;
    initialised = true;
    mapCtl.init(ref.current, view);
    layerManager.init();
    transitCtl.init();
  }, [view]);
  return (
    <div className="map-wrap">
      <div ref={ref} className="map" />
      {!ready && <div className="map-loading">INITIALISING MAP…</div>}
      <MapToolbar />
    </div>
  );
}
