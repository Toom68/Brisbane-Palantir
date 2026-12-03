// Analyst navigation actions: open dossiers, pivot, fly the map, run area analysis.
import { hasCoords } from '../lib/entity.ts';
import { watch } from '../lib/store.ts';
import { mapCtl } from '../map/controller.ts';
import { circleRing } from '../map/geo.ts';
import type { EntityRef, IntelEvent } from '../types.ts';
import { app, isActive, mapVisible, setView, toggleLayer } from './app.ts';
import { addAoi, runAoiReport, type Aoi } from './aoi.ts';
import { activeTarget, dossiers, openTarget, type PickRef } from './dossier.ts';

const ZOOM_FOR: Partial<Record<EntityRef['type'], number>> = { suburb: 13, route: 13, aircraft: 11, warning: 9, 'crime-area': 13, fire: 13 };

export function flyTo(lon: number, lat: number, zoom?: number) {
  const map = mapCtl.map;
  if (!map) return;
  const z = Math.max(map.getZoom(), zoom ?? 15.5);
  if (mapVisible()) map.flyTo({ center: [lon, lat], zoom: z, duration: 1100, essential: true });
  else map.jumpTo({ center: [lon, lat], zoom: z });
}

export function flyToRef(ref: EntityRef) {
  if (hasCoords(ref)) flyTo(ref.lon, ref.lat, ZOOM_FOR[ref.type]);
}

export interface OpenOpts {
  props?: Record<string, unknown>;
  picks?: PickRef[];
  pivot?: boolean;
  fly?: boolean;
  track?: boolean;
  /** switch to the MAP app if the user is in a non-map app */
  showMap?: boolean;
}

/** Open an entity dossier — the core pivot action. */
export function openEntity(ref: EntityRef, opts: OpenOpts = {}) {
  // Catalog layers come back from search as pseudo-entities.
  if (ref.type === 'feature' && ref.id.startsWith('layer:')) {
    const layerId = ref.layerId ?? ref.id.slice(6);
    if (!isActive(layerId)) toggleLayer(layerId, true);
    if (!mapVisible()) setView('map');
    return;
  }
  openTarget({ kind: 'entity', ref, props: opts.props, picks: opts.picks }, { pivot: opts.pivot });
  if (opts.showMap && !mapVisible() && app.get().view !== 'graph' && app.get().view !== 'cases') setView('map');
  if (ref.type === 'vehicle') app.set({ following: !!opts.track });
  if (opts.fly !== false) flyToRef(ref);
}

export function openEvent(e: IntelEvent, opts: { fly?: boolean; pivot?: boolean } = {}) {
  openTarget({ kind: 'event', event: e }, { pivot: opts.pivot });
  if (opts.fly !== false && hasCoords(e)) flyTo(e.lon, e.lat, 14.5);
}

export function openPlace(lon: number, lat: number, radius = 400) {
  openTarget({ kind: 'place', lon, lat, radius });
}

export function openAoi(aoi: Aoi) {
  openTarget({ kind: 'aoi', aoiId: aoi.id });
  runAoiReport(aoi);
}

export function analyzeCircle(center: [number, number], radiusM: number) {
  const aoi = addAoi({ shape: 'circle', polygon: circleRing(center, radiusM, 72), center, radiusM, name: undefined });
  openAoi(aoi);
  return aoi;
}

export function trackVehicle(id: string, title?: string) {
  openEntity({ type: 'vehicle', id, title: title ?? `Vehicle ${id}` }, { track: true, showMap: true });
}

/** Keep the map's selection (vehicle trip drawing, stop highlight) in sync with the active dossier. */
export function initNav() {
  watch(
    dossiers,
    () => activeTarget(),
    (t) => {
      const cur = app.get().selection;
      if (t?.kind === 'entity' && t.ref.type === 'vehicle') {
        if (cur?.type !== 'vehicle' || cur.id !== t.ref.id) app.set({ selection: { type: 'vehicle', id: t.ref.id } });
      } else if (t?.kind === 'entity' && t.ref.type === 'stop') {
        if (cur?.type !== 'stop' || cur.stopId !== t.ref.id) app.set({ selection: { type: 'stop', stopId: t.ref.id, name: t.ref.title }, following: false });
      } else if (cur) app.set({ selection: null, following: false });
    },
  );
}
