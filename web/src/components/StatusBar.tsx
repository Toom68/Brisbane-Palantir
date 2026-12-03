import { useEffect, useRef } from 'react';
import { useStore } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { app } from '../state/app.ts';
import { kpi } from '../state/kpi.ts';
import { transit } from '../state/transit.ts';

export function StatusBar() {
  const coordRef = useRef<HTMLSpanElement>(null);
  const zoomRef = useRef<HTMLSpanElement>(null);
  const ready = useStore(app, (s) => s.mapReady);
  const status = useStore(app, (s) => s.status);
  const catalogState = useStore(app, (s) => s.catalogState);
  const nCatalog = useStore(app, (s) => s.catalog.length);
  const vstate = useStore(transit, (s) => s.vehiclesState);
  const feeds = useStore(kpi, (s) => s.feeds);
  const feedsError = useStore(kpi, (s) => s.feedsError);

  useEffect(() => {
    if (!ready) return;
    // Imperative DOM updates: no React renders on mouse move.
    mapCtl.setCoordsListener((lng, lat) => {
      if (coordRef.current) coordRef.current.textContent = `${lat.toFixed(5)}, ${lng.toFixed(5)}`;
    });
    const map = mapCtl.map;
    const onZoom = () => {
      if (zoomRef.current) zoomRef.current.textContent = `z${map.getZoom().toFixed(2)}  ${Math.round(map.getBearing())}°  ${Math.round(map.getPitch())}°`;
    };
    onZoom();
    map.on('move', onZoom);
    return () => {
      map.off('move', onZoom);
      mapCtl.setCoordsListener(null);
    };
  }, [ready]);

  const vals = Object.values(status);
  const loading = vals.filter((s) => s.state === 'loading').length;
  const errors = vals.filter((s) => s.state === 'error').length;
  const badFeeds = feeds?.filter((f) => f.ok === false) ?? [];

  return (
    <footer className="statusbar">
      <span className="item-s">
        CURSOR <b ref={coordRef}>—</b>
      </span>
      <span className="item-s">
        VIEW <b ref={zoomRef}>—</b>
      </span>
      <span className="grow" />
      {loading > 0 && (
        <span className="item-s">
          <span className="spinner" /> {loading} loading
        </span>
      )}
      {errors > 0 && <span className="item-s" style={{ color: 'var(--red)' }}>{errors} layer error{errors > 1 ? 's' : ''}</span>}
      <span className="item-s" title={badFeeds.map((f) => `${f.title ?? f.id}: ${f.error ?? 'down'}`).join('\n') || feedsError}>
        <span className={`live-dot ${feeds ? (badFeeds.length ? 'bad' : '') : 'off'}`} /> FEEDS <b>{feeds ? `${feeds.length - badFeeds.length}/${feeds.length}` : feedsError ? 'n/a' : '…'}</b>
      </span>
      <span className="item-s">
        <span className={`live-dot ${vstate === 'ready' ? '' : vstate === 'error' ? 'bad' : 'off'}`} /> GTFS-RT <b>{vstate.toUpperCase()}</b>
      </span>
      <span className="item-s">
        CATALOG <b>{catalogState === 'ready' ? nCatalog.toLocaleString() : catalogState.toUpperCase()}</b>
      </span>
      <span className="item-s">AEST UTC+10</span>
    </footer>
  );
}
