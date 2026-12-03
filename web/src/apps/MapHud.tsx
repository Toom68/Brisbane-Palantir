import { useEffect, useRef } from 'react';
import { toMGRS } from '../lib/mgrs.ts';
import { useStore } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { app } from '../state/app.ts';
import { ui } from '../state/ui.ts';

/** Heads-up display: cursor lat/lon + MGRS, view state, centre reticle, draw-mode banner. */
export function MapHud() {
  const ready = useStore(app, (s) => s.mapReady);
  const hud = useStore(ui, (s) => s.overlays.hud);
  const draw = useStore(ui, (s) => s.draw);
  const latRef = useRef<HTMLSpanElement>(null);
  const mgrsRef = useRef<HTMLSpanElement>(null);
  const viewRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!ready) return;
    mapCtl.setCoordsListener((lng, lat) => {
      if (latRef.current) latRef.current.textContent = `${lat >= 0 ? 'N' : 'S'} ${Math.abs(lat).toFixed(5)}  ${lng >= 0 ? 'E' : 'W'} ${Math.abs(lng).toFixed(5)}`;
      if (mgrsRef.current) mgrsRef.current.textContent = toMGRS(lat, lng);
    });
    const map = mapCtl.map;
    const onMove = () => {
      if (viewRef.current) viewRef.current.textContent = `Z ${map.getZoom().toFixed(2)}  BRG ${String(Math.round((map.getBearing() + 360) % 360)).padStart(3, '0')}°  PIT ${Math.round(map.getPitch())}°`;
    };
    onMove();
    map.on('move', onMove);
    return () => {
      map.off('move', onMove);
      mapCtl.setCoordsListener(null);
    };
  }, [ready]);

  return (
    <>
      <div className={`hud ${hud ? '' : 'off'}`}>
        <div className="hud-row">
          <span className="hud-k">CURSOR</span>
          <span ref={latRef} className="hud-v">—</span>
        </div>
        <div className="hud-row">
          <span className="hud-k">MGRS</span>
          <span ref={mgrsRef} className="hud-v">—</span>
        </div>
        <div className="hud-row">
          <span className="hud-k">VIEW</span>
          <span ref={viewRef} className="hud-v">—</span>
        </div>
      </div>
      {hud && (
        <svg className="reticle" width="44" height="44" viewBox="0 0 44 44" aria-hidden>
          <path d="M22 4v10M22 30v10M4 22h10M30 22h10" stroke="currentColor" strokeWidth="1" />
          <circle cx="22" cy="22" r="1.5" fill="currentColor" />
        </svg>
      )}
      {hud && <div className="hud-frame" aria-hidden />}
      {draw && (
        <div className="draw-banner">
          <b>DRAW AOI · {draw === 'rect' ? 'RECTANGLE' : draw === 'circle' ? 'RADIUS' : 'POLYGON'}</b>
          <span>{draw === 'polygon' ? 'Click to add vertices · double-click or Enter to finish · Backspace undo' : 'Click and drag on the map'}</span>
          <button className="btn" onClick={() => ui.set({ draw: null })}>
            Cancel (Esc)
          </button>
        </div>
      )}
    </>
  );
}
