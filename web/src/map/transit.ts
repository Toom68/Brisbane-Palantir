import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import type { GeoJSONSource, LayerSpecification, MapGeoJSONFeature } from 'maplibre-gl';
import { api, HttpError, poll } from '../api.ts';
import { normalizeHex } from '../lib/color.ts';
import { fmtDelay, toMs } from '../lib/time.ts';
import { watch } from '../lib/store.ts';
import { app, mapVisible, setStatus } from '../state/app.ts';
import { openEntity } from '../state/nav.ts';
import { emptyCounts, transit } from '../state/transit.ts';
import type { EntityRef, StopProps, TransitMode, VehicleCollection, VehicleProps } from '../types.ts';
import { ANCHOR_TOP, mapCtl, tooltipHtml } from './controller.ts';
import { bboxOf, bearingDeg, distanceM, emptyFC } from './geo.ts';
import { ICON_PIXEL_RATIO, MODE_COLORS, drawVehicleIcon, vehicleIconId } from './icons.ts';

const POLL_MS = 10_000;
const DETAIL_MS = 15_000;
const VEH = 'transit:vehicles';
const STOPS = 'transit:stops';

const SRC = {
  veh: 'bp-t-veh',
  stops: 'bp-t-stops',
  trip: 'bp-t-trip',
  route: 'bp-t-route',
};

const useMock = import.meta.env.DEV && new URLSearchParams(location.search).has('mock');

interface Anim {
  props: VehicleProps;
  from: [number, number];
  to: [number, number];
  t0: number;
  dur: number;
  bearing?: number;
  icon: string;
}

const MODES: TransitMode[] = ['bus', 'rail', 'ferry', 'tram', 'other'];
const normMode = (m: unknown): TransitMode => (MODES.includes(m as TransitMode) ? (m as TransitMode) : 'other');

class TransitController {
  private anims = new Map<string, Anim>();
  private lastPollAt = 0;
  private stopVehPoll: (() => void) | null = null;
  private stopDetailPoll: (() => void) | null = null;
  private raf = 0;
  private pushing = false;
  private lastPush = 0;
  private dirty = true;
  private stopsLoading = false;
  private routeCtrl: AbortController | null = null;

  init() {
    const map = mapCtl.map;
    mapCtl.addImageProvider((id) => {
      const img = drawVehicleIcon(id);
      if (!img) return false;
      if (!map.hasImage(id)) map.addImage(id, img, { pixelRatio: ICON_PIXEL_RATIO });
      return true;
    });
    mapCtl.onStyle(() => this.install());

    mapCtl.onClickKind(['vehicle'], (_k, feats) => {
      const id = feats[0].properties?.id;
      if (id == null) return false;
      const ref = this.vehicleRef(String(id));
      openEntity(ref, { track: true, fly: false });
      this.selectVehicle(String(id), true);
      return true;
    });
    mapCtl.onClickKind(['stop', 'tripStop'], (_k, feats, lngLat) => {
      const p = feats[0].properties ?? {};
      const g = feats[0].geometry;
      const pos = g.type === 'Point' ? (g.coordinates as [number, number]) : lngLat;
      if (!p.stopId) return false;
      openEntity(
        { type: 'stop', id: String(p.stopId), title: String(p.name ?? p.stopName ?? p.stopId), subtitle: p.code ? `Stop ${p.code}` : 'Stop', lon: pos[0], lat: pos[1], layerId: STOPS },
        { props: p as Record<string, unknown>, fly: false },
      );
      return true;
    });

    map.on('dragstart', () => {
      if (app.get().following) app.set({ following: false });
    });
    map.on('moveend', () => this.maybeLoadStops());
    watch(app, (s) => s.mapReady, () => this.maybeLoadStops());

    watch(app, (s) => s.active, () => this.syncActive(), true);
    watch(app, (s) => s.transitModes, () => this.kick());
    watch(app, (s) => s.transitRoute, (r) => this.onRoute(r));
    watch(app, (s) => s.selection, (sel, prev) => this.onSelection(sel, prev));
    watch(app, (s) => s.following, (f) => f && this.kick());
    watch(app, (s) => s.view, () => this.kick());

    // ancillary feeds for panels/KPIs
    poll(async (signal) => {
      try {
        transit.set({ stats: await api.stats(signal) });
      } catch {
        /* optional */
      }
    }, 15_000);
    poll(async (signal) => {
      try {
        const alerts = await api.alerts(signal);
        transit.set({ alerts: Array.isArray(alerts) ? alerts : [], alertsError: undefined });
      } catch (e) {
        transit.set({ alertsError: errMsg(e), alerts: transit.get().alerts ?? [] });
      }
    }, 60_000);
    poll(async (signal) => {
      try {
        const routes = await api.routes(signal);
        transit.set({ routes: Array.isArray(routes) ? routes : [], routesError: undefined });
      } catch (e) {
        transit.set({ routesError: errMsg(e), routes: transit.get().routes ?? [] });
      }
    }, 60_000);
  }

  // ---------- layers ----------
  private install() {
    const map = mapCtl.map;
    const addSrc = (id: string) => {
      if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: emptyFC() });
    };
    addSrc(SRC.route);
    addSrc(SRC.trip);
    if (!map.getSource(SRC.stops)) map.addSource(SRC.stops, { type: 'geojson', data: transit.get().stops ?? emptyFC() });
    if (!map.getSource(SRC.veh)) map.addSource(SRC.veh, { type: 'geojson', data: emptyFC() });
    const font = mapCtl.basemap.font;
    const fontBold = mapCtl.basemap.fontBold;
    const dark = mapCtl.basemap.dark;
    const stopMin = app.get().catalogById.get(STOPS)?.minZoom ?? 14;
    const layers: LayerSpecification[] = [
      {
        id: 'bp-t-route-casing',
        type: 'line',
        source: SRC.route,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#000', 'line-opacity': 0.55, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 9] },
      },
      {
        id: 'bp-t-route-line',
        type: 'line',
        source: SRC.route,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['to-color', ['get', 'color'], '#22d3ee'],
          'line-opacity': 0.9,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2, 16, 5],
        },
      },
      {
        id: 'bp-t-trip-casing',
        type: 'line',
        source: SRC.trip,
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#000', 'line-opacity': 0.6, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 16, 11] },
      },
      {
        id: 'bp-t-trip-line',
        type: 'line',
        source: SRC.trip,
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['to-color', ['get', 'color'], '#22d3ee'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 16, 6],
        },
      },
      {
        id: 'bp-t-stops',
        type: 'circle',
        source: SRC.stops,
        minzoom: stopMin,
        paint: {
          'circle-color': dark ? '#0b1118' : '#ffffff',
          'circle-stroke-color': dark ? '#c9d4df' : '#1f2937',
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 14, 1.2, 18, 2],
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2.8, 18, 6],
        },
      },
      {
        id: 'bp-t-stop-sel',
        type: 'circle',
        source: SRC.stops,
        filter: ['==', ['get', 'stopId'], '__none__'],
        paint: {
          'circle-color': '#f59e0b',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 5, 18, 10],
          'circle-stroke-color': '#000',
          'circle-stroke-width': 2,
        },
      },
      {
        id: 'bp-t-stops-label',
        type: 'symbol',
        source: SRC.stops,
        minzoom: 16.5,
        layout: {
          'text-field': ['get', 'name'],
          'text-font': font,
          'text-size': 10.5,
          'text-offset': [0, 1],
          'text-anchor': 'top',
          'text-max-width': 9,
          'text-optional': true,
        },
        paint: {
          'text-color': dark ? '#9fb0c2' : '#334155',
          'text-halo-color': dark ? 'rgba(0,0,0,0.85)' : 'rgba(255,255,255,0.9)',
          'text-halo-width': 1.2,
        },
      },
      {
        id: 'bp-t-trip-stops',
        type: 'circle',
        source: SRC.trip,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-color': '#05080c',
          'circle-stroke-color': ['to-color', ['get', 'color'], '#22d3ee'],
          'circle-stroke-width': 2,
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 10, 3, 16, 5.5],
        },
      },
      {
        id: 'bp-t-trip-stops-label',
        type: 'symbol',
        source: SRC.trip,
        filter: ['==', ['geometry-type'], 'Point'],
        minzoom: 12.5,
        layout: {
          'text-field': ['concat', ['get', 'eta'], '  ', ['get', 'stopName']],
          'text-font': font,
          'text-size': 10.5,
          'text-variable-anchor': ['left', 'right', 'bottom', 'top'],
          'text-radial-offset': 0.9,
          'text-justify': 'auto',
          'text-max-width': 16,
          'text-padding': 3,
        },
        paint: {
          'text-color': dark ? '#e6edf3' : '#0f172a',
          'text-halo-color': dark ? 'rgba(0,0,0,0.9)' : 'rgba(255,255,255,0.95)',
          'text-halo-width': 1.4,
        },
      },
      {
        id: 'bp-t-veh-sel',
        type: 'circle',
        source: SRC.veh,
        filter: ['==', ['get', 'id'], '__none__'],
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 9, 16, 22],
          'circle-color': 'rgba(245,158,11,0.18)',
          'circle-stroke-color': '#f59e0b',
          'circle-stroke-width': 1.5,
          'circle-pitch-alignment': 'map',
        },
      },
      {
        id: 'bp-t-veh',
        type: 'symbol',
        source: SRC.veh,
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-rotate': ['coalesce', ['get', 'bearing'], 0],
          'icon-rotation-alignment': 'map',
          'icon-pitch-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.34, 11, 0.46, 14, 0.75, 17, 1],
          'symbol-sort-key': ['get', 'rank'],
        },
        paint: {},
      },
      {
        id: 'bp-t-veh-label',
        type: 'symbol',
        source: SRC.veh,
        minzoom: 13,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': fontBold,
          'text-size': ['interpolate', ['linear'], ['zoom'], 13, 9.5, 17, 12],
          'text-offset': [0, 1.35],
          'text-anchor': 'top',
          'text-allow-overlap': false,
          'text-optional': true,
          'text-padding': 1,
        },
        paint: {
          'text-color': dark ? '#f1f5f9' : '#0f172a',
          'text-halo-color': dark ? 'rgba(0,0,0,0.9)' : 'rgba(255,255,255,0.95)',
          'text-halo-width': 1.4,
        },
      },
    ];
    for (const l of layers) if (!map.getLayer(l.id)) map.addLayer(l, ANCHOR_TOP);

    mapCtl.registerInteractive('bp-t-veh', {
      kind: 'vehicle',
      tooltip: (f) => {
        const p = f.properties as Record<string, unknown>;
        const title = `${p.label || p.mode} ${p.headsign ? '→ ' + p.headsign : ''}`;
        const sub = [String(p.mode).toUpperCase(), p.delay != null && p.delay !== '' ? fmtDelay(Number(p.delay)) : null, `#${p.vlabel || p.id}`]
          .filter(Boolean)
          .join(' · ');
        return tooltipHtml(title, sub, String(p.color));
      },
    });
    mapCtl.registerInteractive('bp-t-stops', {
      kind: 'stop',
      tooltip: (f) => tooltipHtml(String(f.properties?.name ?? 'Stop'), `Stop ${f.properties?.code ?? f.properties?.stopId} · click for departures`),
    });
    mapCtl.registerInteractive('bp-t-trip-stops', {
      kind: 'tripStop',
      tooltip: (f) => tooltipHtml(String(f.properties?.stopName ?? 'Stop'), String(f.properties?.etaLong ?? '')),
    });

    this.applyVisibility();
    this.applySelectionFilters();
    // restore overlays after style swap
    this.dirty = true;
    this.kick();
    if (app.get().transitRoute) this.onRoute(app.get().transitRoute);
    this.drawTrip();
  }

  private activeEntry(id: string) {
    return app.get().active.find((a) => a.id === id);
  }

  private applyVisibility() {
    const map = mapCtl.map;
    if (!mapCtl.styleReady) return;
    const v = this.activeEntry(VEH);
    const s = this.activeEntry(STOPS);
    const set = (ids: string[], on: boolean, opacity: number) => {
      for (const id of ids) {
        if (!map.getLayer(id)) continue;
        map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
        const type = map.getLayer(id)!.type;
        if (type === 'symbol') {
          map.setPaintProperty(id, 'icon-opacity', opacity);
          map.setPaintProperty(id, 'text-opacity', opacity);
        } else if (type === 'circle') {
          map.setPaintProperty(id, 'circle-opacity', opacity);
          map.setPaintProperty(id, 'circle-stroke-opacity', opacity);
        }
      }
    };
    set(['bp-t-veh', 'bp-t-veh-label', 'bp-t-veh-sel'], !!v?.visible, v?.opacity ?? 1);
    set(['bp-t-stops', 'bp-t-stops-label'], !!s?.visible, s?.opacity ?? 1);
  }

  private syncActive() {
    const v = this.activeEntry(VEH);
    if (v && !this.stopVehPoll) {
      setStatus(VEH, { state: 'loading' });
      this.stopVehPoll = poll((signal) => this.pollVehicles(signal), POLL_MS);
    } else if (!v && this.stopVehPoll) {
      this.stopVehPoll();
      this.stopVehPoll = null;
      this.anims.clear();
      this.dirty = true;
      this.push(true);
      transit.set({ vehiclesState: 'idle', counts: emptyCounts(), shown: 0 });
      setStatus(VEH, null);
    }
    if (!this.activeEntry(STOPS)) setStatus(STOPS, null);
    this.maybeLoadStops();
    this.applyVisibility();
  }

  private async maybeLoadStops() {
    const entry = this.activeEntry(STOPS);
    if (!entry || !mapCtl.ready) return;
    const minZoom = app.get().catalogById.get(STOPS)?.minZoom ?? 14;
    const zoom = mapCtl.map.getZoom();
    const st = transit.get().stops;
    if (st) {
      setStatus(STOPS, zoom < minZoom ? { state: 'zoom', minZoom, count: st.features.length } : { state: 'ready', count: st.features.length });
      return;
    }
    if (zoom < minZoom - 1) {
      setStatus(STOPS, { state: 'zoom', minZoom });
      return;
    }
    await this.loadStops();
  }

  /** Fetch stops (also used by global search). */
  async loadStops() {
    if (transit.get().stops || this.stopsLoading) return transit.get().stops;
    this.stopsLoading = true;
    if (this.activeEntry(STOPS)) setStatus(STOPS, { state: 'loading' });
    try {
      const fc = await api.stops();
      transit.set({ stops: fc });
      const src = mapCtl.map.getSource(SRC.stops) as GeoJSONSource | undefined;
      src?.setData(fc);
      if (this.activeEntry(STOPS)) {
        const minZoom = app.get().catalogById.get(STOPS)?.minZoom ?? 14;
        setStatus(STOPS, mapCtl.map.getZoom() < minZoom ? { state: 'zoom', minZoom, count: fc.features.length } : { state: 'ready', count: fc.features.length });
      }
      return fc;
    } catch (e) {
      if (this.activeEntry(STOPS)) setStatus(STOPS, { state: 'error', error: errMsg(e) });
      return null;
    } finally {
      this.stopsLoading = false;
    }
  }

  // ---------- vehicles ----------
  private async pollVehicles(signal: AbortSignal) {
    if (transit.get().vehiclesState === 'idle') transit.set({ vehiclesState: 'loading' });
    let fc: VehicleCollection;
    try {
      if (useMock) {
        const { mockVehicles } = await import('../dev/mock.ts');
        fc = mockVehicles();
      } else fc = await api.vehicles(signal);
    } catch (e) {
      if (signal.aborted) return;
      const msg = e instanceof HttpError && e.status === 404 ? 'Transit feed unavailable (404)' : errMsg(e);
      transit.set({ vehiclesState: 'error', vehiclesError: msg });
      setStatus(VEH, { state: 'error', error: msg });
      return;
    }
    if (!this.activeEntry(VEH)) return;
    this.ingest(fc);
  }

  private ingest(fc: VehicleCollection) {
    const now = performance.now();
    const interval = this.lastPollAt ? Math.min(20_000, Math.max(3000, now - this.lastPollAt)) : POLL_MS;
    this.lastPollAt = now;
    const seen = new Set<string>();
    const counts = emptyCounts();
    for (const f of fc.features ?? []) {
      const p = f?.properties;
      const g = f?.geometry;
      if (!p || !g || g.type !== 'Point') continue;
      const id = String(p.id ?? f.id ?? '');
      if (!id) continue;
      const to: [number, number] = [g.coordinates[0], g.coordinates[1]];
      if (!Number.isFinite(to[0]) || !Number.isFinite(to[1])) continue;
      seen.add(id);
      const mode = normMode(p.mode);
      const props: VehicleProps = { ...p, id, mode };
      counts[mode]++;
      counts.total++;
      const prev = this.anims.get(id);
      let from = to;
      let bearing = typeof p.bearing === 'number' && Number.isFinite(p.bearing) ? p.bearing : undefined;
      if (prev) {
        const cur = position(prev, now);
        const d = distanceM(cur, to);
        if (d < 3000) from = cur;
        if (bearing == null) bearing = d > 8 ? bearingDeg(cur, to) : prev.bearing;
      }
      const icon = vehicleIconId(mode, p.routeColor, bearing != null);
      this.anims.set(id, { props, from, to, t0: now, dur: from === to ? 0 : interval * 1.02, bearing, icon });
    }
    for (const id of this.anims.keys()) if (!seen.has(id)) this.anims.delete(id);

    const feedTs = typeof fc.timestamp === 'number' ? fc.timestamp : undefined;
    transit.set({ vehiclesState: 'ready', vehiclesError: undefined, counts, feedTimestamp: feedTs, lastPoll: Date.now() });
    this.updateSelectedProps();
    this.dirty = true;
    this.kick();
  }

  private updateSelectedProps() {
    const sel = app.get().selection;
    if (sel?.type !== 'vehicle') return;
    const a = this.anims.get(sel.id);
    transit.set({ selected: a ? a.props : transit.get().selected, selectedPos: a ? a.to : transit.get().selectedPos });
  }

  private passes(p: VehicleProps) {
    const s = app.get();
    if (!s.transitModes[p.mode]) return false;
    if (s.transitRoute && p.routeId !== s.transitRoute) return false;
    return true;
  }

  private kick() {
    this.dirty = true;
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private frame(_t: number) {
    this.raf = 0;
    if (!mapVisible()) return; // resumed by the view watcher
    const now = performance.now();
    let animating = false;
    for (const a of this.anims.values()) {
      if (a.dur && now < a.t0 + a.dur) {
        animating = true;
        break;
      }
    }
    if (animating || this.dirty) this.push(false);
    // follow mode
    const s = app.get();
    if (s.following && s.selection?.type === 'vehicle') {
      const a = this.anims.get(s.selection.id);
      const map = mapCtl.map;
      if (a && !map.isMoving()) map.setCenter(position(a, now));
    }
    if (animating || this.dirty || s.following) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  /** Push current interpolated positions to the GPU, with backpressure on the worker. */
  private push(force: boolean) {
    const map = mapCtl.map;
    const src = map?.getSource(SRC.veh) as GeoJSONSource | undefined;
    if (!src || !mapCtl.styleReady) return;
    const now = performance.now();
    if (!force) {
      if (this.pushing) return;
      const v = this.activeEntry(VEH);
      if (!v?.visible || !mapVisible()) return;
      // Sub-pixel motion at low zoom doesn't need 30 fps updates.
      const z = map.getZoom();
      const minGap = z < 11 ? 250 : z < 13 ? 100 : z < 15 ? 50 : 33;
      if (now - this.lastPush < minGap) return;
    }
    this.dirty = false;
    this.lastPush = now;
    const feats: Feature<Point>[] = [];
    for (const a of this.anims.values()) {
      const p = a.props;
      if (!this.passes(p)) continue;
      const pos = position(a, now);
      feats.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: pos },
        properties: {
          id: p.id,
          icon: a.icon,
          bearing: a.bearing ?? 0,
          label: p.routeShortName ?? '',
          headsign: p.headsign ?? '',
          mode: p.mode,
          color: normalizeHex(p.routeColor, MODE_COLORS[p.mode]),
          delay: p.delaySeconds ?? '',
          vlabel: p.label ?? '',
          rank: p.mode === 'rail' ? 3 : p.mode === 'ferry' ? 2 : p.mode === 'tram' ? 1 : 0,
        },
      });
    }
    const shown = feats.length;
    if (transit.get().shown !== shown || app.get().status[VEH]?.count !== shown) {
      transit.set({ shown });
      if (this.activeEntry(VEH)) setStatus(VEH, { state: 'ready', count: shown, updated: transit.get().lastPoll });
    }
    this.pushing = true;
    const done = () => {
      this.pushing = false;
    };
    try {
      const r = src.setData({ type: 'FeatureCollection', features: feats }) as unknown;
      if (r && typeof (r as Promise<void>).then === 'function') (r as Promise<void>).then(done, done);
      else done();
    } catch {
      done();
    }
  }

  // ---------- selection ----------
  /** Centre on a vehicle and optionally follow it (selection itself is driven by the active dossier). */
  selectVehicle(id: string, follow: boolean) {
    app.set({ following: follow });
    const a = this.anims.get(id);
    if (a) {
      const map = mapCtl.map;
      map.easeTo({ center: position(a, performance.now()), zoom: Math.max(map.getZoom(), 14.5), duration: 900 });
    }
  }

  /** Current (interpolated) position of a vehicle, if tracked. */
  getPosition(id: string): [number, number] | null {
    const a = this.anims.get(id);
    return a ? position(a, performance.now()) : null;
  }

  vehicleRef(id: string): EntityRef {
    const p = this.anims.get(id)?.props;
    const pos = this.getPosition(id);
    return {
      type: 'vehicle',
      id,
      title: p ? `${p.routeShortName ?? ''}${p.headsign ? ` → ${p.headsign}` : ''}`.trim() || `Vehicle ${id}` : `Vehicle ${id}`,
      subtitle: p ? `${p.mode} #${p.label ?? id}` : undefined,
      lon: pos?.[0],
      lat: pos?.[1],
      layerId: VEH,
    };
  }

  getVehicle(id: string) {
    return this.anims.get(id)?.props ?? null;
  }

  vehicleList(): VehicleProps[] {
    return [...this.anims.values()].map((a) => a.props);
  }

  private onSelection(sel: ReturnType<typeof app.get>['selection'], prev: ReturnType<typeof app.get>['selection']) {
    const vid = sel?.type === 'vehicle' ? sel.id : null;
    const pvid = prev?.type === 'vehicle' ? prev.id : null;
    if (vid !== pvid) {
      this.stopDetailPoll?.();
      this.stopDetailPoll = null;
      transit.set({ detail: null, detailState: 'idle', detailError: undefined, selected: vid ? this.getVehicle(vid) : null, selectedPos: null });
      if (vid) {
        transit.set({ detailState: 'loading' });
        this.stopDetailPoll = poll(async (signal) => {
          try {
            const d = await api.vehicle(vid, signal);
            if (app.get().selection?.type !== 'vehicle' || (app.get().selection as { id: string }).id !== vid) return;
            transit.set({ detail: d, detailState: 'ready', detailError: undefined });
            this.drawTrip();
          } catch (e) {
            if (signal.aborted) return;
            transit.set({ detailState: 'error', detailError: errMsg(e) });
          }
        }, DETAIL_MS);
      }
      this.drawTrip();
    }
    this.applySelectionFilters();
    this.kick();
  }

  private applySelectionFilters() {
    const map = mapCtl.map;
    if (!mapCtl.styleReady) return;
    const sel = app.get().selection;
    if (map.getLayer('bp-t-veh-sel')) map.setFilter('bp-t-veh-sel', ['==', ['get', 'id'], sel?.type === 'vehicle' ? sel.id : '__none__']);
    if (map.getLayer('bp-t-stop-sel')) map.setFilter('bp-t-stop-sel', ['==', ['get', 'stopId'], sel?.type === 'stop' ? sel.stopId : '__none__']);
  }

  private drawTrip() {
    const map = mapCtl.map;
    const src = map?.getSource(SRC.trip) as GeoJSONSource | undefined;
    if (!src) return;
    const t = transit.get();
    const sel = app.get().selection;
    if (sel?.type !== 'vehicle' || !t.detail) {
      src.setData(emptyFC());
      return;
    }
    const color = normalizeHex(t.selected?.routeColor, MODE_COLORS[t.selected?.mode ?? 'bus']);
    const feats: Feature[] = [];
    if (t.detail.shape?.geometry) feats.push({ ...t.detail.shape, properties: { ...(t.detail.shape.properties ?? {}), color } });
    const nowMs = Date.now();
    for (const u of t.detail.upcoming ?? []) {
      if (!Number.isFinite(u.lon) || !Number.isFinite(u.lat)) continue;
      const tm = toMs(u.arrivalTime ?? u.departureTime);
      const mins = tm != null ? Math.round((tm - nowMs) / 60000) : null;
      feats.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [u.lon!, u.lat!] },
        properties: {
          stopId: u.stopId,
          stopName: u.stopName ?? u.stopId,
          color,
          eta: mins == null ? '' : mins <= 0 ? 'due' : `${mins}m`,
          etaLong: mins == null ? '' : mins <= 0 ? 'Arriving now' : `Arriving in ${mins} min`,
        },
      });
    }
    src.setData({ type: 'FeatureCollection', features: feats });
  }

  // ---------- route filter ----------
  private async onRoute(routeId: string | null) {
    const map = mapCtl.map;
    const src = map.getSource(SRC.route) as GeoJSONSource | undefined;
    this.routeCtrl?.abort();
    this.kick();
    if (!routeId) {
      src?.setData(emptyFC());
      return;
    }
    const ctrl = new AbortController();
    this.routeCtrl = ctrl;
    try {
      const fc = await api.routeShape(routeId, ctrl.signal);
      const info = transit.get().routes?.find((r) => r.routeId === routeId);
      const color = normalizeHex(info?.color, MODE_COLORS[info?.mode ?? 'bus']);
      const data: FeatureCollection<LineString> = {
        type: 'FeatureCollection',
        features: (fc.features ?? []).map((f) => ({ ...f, properties: { ...(f.properties ?? {}), color: f.properties?.color ?? color } })),
      };
      (map.getSource(SRC.route) as GeoJSONSource | undefined)?.setData(data);
      const b = bboxOf(data);
      if (b && app.get().selection?.type !== 'vehicle') map.fitBounds(b, { padding: 80, maxZoom: 15, duration: 900 });
    } catch {
      /* shape optional */
    }
  }
}

function position(a: Anim, now: number): [number, number] {
  if (!a.dur || now >= a.t0 + a.dur) return a.to;
  const k = Math.max(0, (now - a.t0) / a.dur);
  return [a.from[0] + (a.to[0] - a.from[0]) * k, a.from[1] + (a.to[1] - a.from[1]) * k];
}

function errMsg(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export const transitCtl = new TransitController();
export type { StopProps, MapGeoJSONFeature };
