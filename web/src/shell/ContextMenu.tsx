import { useEffect, useRef } from 'react';
import { useStore } from '../lib/store.ts';
import { toMGRS } from '../lib/mgrs.ts';
import { analyzeCircle, openPlace } from '../state/nav.ts';
import { pushToast } from '../state/toasts.ts';
import { addMarker, ui } from '../state/ui.ts';
import { EntityIcon } from '../components/EntityIcon.tsx';

export function ContextMenu() {
  const cm = useStore(ui, (s) => s.contextMenu);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!cm) return;
    const close = (e: Event) => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return;
      ui.set({ contextMenu: null });
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && ui.set({ contextMenu: null });
    window.addEventListener('mousedown', close);
    window.addEventListener('wheel', close, { passive: true });
    window.addEventListener('keydown', esc);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('wheel', close);
      window.removeEventListener('keydown', esc);
    };
  }, [cm]);
  if (!cm) return null;
  const [lon, lat] = cm.lngLat;
  const run = (fn: () => void) => () => {
    fn();
    ui.set({ contextMenu: null });
  };
  const x = Math.min(cm.x, window.innerWidth - 250);
  const y = Math.min(cm.y, window.innerHeight - 240);
  const copy = (txt: string) => {
    navigator.clipboard?.writeText(txt);
    pushToast({ title: 'Copied', sub: txt, severity: 'info' }, 2500);
  };
  return (
    <div className="ctx" ref={ref} style={{ left: x, top: y }} onContextMenu={(e) => e.preventDefault()}>
      <div className="ctx-head mono">
        {lat.toFixed(5)}, {lon.toFixed(5)}
        <div className="dim">{toMGRS(lat, lon)}</div>
      </div>
      <button className="ctx-i" onClick={run(() => openPlace(lon, lat, 400))}>
        <EntityIcon type="place" size={13} /> What's here?
      </button>
      <button className="ctx-i" onClick={run(() => analyzeCircle([lon, lat], 500))}>
        <EntityIcon type="aoi" size={13} /> Analyze area within 500 m
      </button>
      <button className="ctx-i" onClick={run(() => analyzeCircle([lon, lat], 1000))}>
        <EntityIcon type="aoi" size={13} /> Analyze area within 1 km
      </button>
      <button className="ctx-i" onClick={run(() => addMarker(lon, lat))}>
        <EntityIcon type="marker" size={13} /> Drop marker
      </button>
      <div className="ctx-sep" />
      <button className="ctx-i" onClick={run(() => copy(`${lat.toFixed(6)}, ${lon.toFixed(6)}`))}>
        Copy lat, lon
      </button>
      <button className="ctx-i" onClick={run(() => copy(toMGRS(lat, lon)))}>
        Copy MGRS
      </button>
    </div>
  );
}
