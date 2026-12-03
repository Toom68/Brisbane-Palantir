import {
  Map as MLMap,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type MapGeoJSONFeature,
  type MapOptions,
  type PointLike,
} from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { escapeHtml } from '../lib/format.ts';
import { watch } from '../lib/store.ts';
import { app } from '../state/app.ts';
import { setView, type ViewState } from '../state/persist.ts';
import { BUILDINGS_ATTRIBUTION, BUILDINGS_TILEJSON, basemapById, type Basemap } from './basemaps.ts';

setWorkerUrl(workerUrl);

export type InteractiveKind = 'generic' | 'cluster' | 'vehicle' | 'stop' | 'tripStop' | 'event' | 'marker' | 'caseEntity' | 'aoi';

export interface InteractiveLayer {
  kind: InteractiveKind;
  /** catalog layer id (for generic/cluster) */
  layerId?: string;
  tooltip?: (f: MapGeoJSONFeature) => string | null; // returns HTML
}

export type ClickHandler = (kind: InteractiveKind, features: MapGeoJSONFeature[], lngLat: [number, number]) => boolean;

/** Ordered top → bottom anchors. Generic overlay layers are inserted below ANCHOR_TRANSIT. */
export const ANCHOR_TRANSIT = 'bp-anchor-transit';
export const ANCHOR_TOP = 'bp-anchor-top';

class MapController {
  map!: MLMap;
  basemap: Basemap = basemapById('dark');
  private interactive = new Map<string, InteractiveLayer>();
  private styleHooks = new Set<() => void>();
  private clickHandlers: Array<{ kinds: InteractiveKind[]; fn: ClickHandler }> = [];
  private hovered: { source: string; id: string | number } | null = null;
  private tooltipEl: HTMLDivElement | null = null;
  private coordsListener: ((lng: number, lat: number) => void) | null = null;
  private raf = 0;
  private lastMouse: { x: number; y: number; lng: number; lat: number } | null = null;
  ready = false;
  /** returns true while a modal map tool (e.g. AOI drawing) owns clicks */
  clickGuard: (() => boolean) | null = null;
  contextHandler: ((x: number, y: number, lngLat: [number, number]) => void) | null = null;
  /** called when the user clicks empty map */
  emptyClick: ((lngLat: [number, number]) => void) | null = null;
  /** false while a style swap is in progress */
  styleReady = false;

  init(container: HTMLElement, view: ViewState) {
    this.basemap = basemapById(app.get().basemap);
    document.documentElement.dataset.basemap = this.basemap.dark ? 'dark' : 'light';
    const map = new MLMap({
      container,
      style: this.basemap.style,
      center: view.center,
      zoom: view.zoom,
      bearing: view.bearing,
      pitch: view.pitch,
      maxPitch: 70,
      attributionControl: { compact: true },
      hash: false,
      fadeDuration: 150,
      canvasContextAttributes: { antialias: true },
    } as MapOptions);
    this.map = map;
    if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug')) (window as unknown as { __map: MLMap }).__map = map;

    map.addControl(new NavigationControl({ visualizePitch: true }), 'bottom-right');
    map.addControl(new ScaleControl({ maxWidth: 110, unit: 'metric' }), 'bottom-right');

    this.tooltipEl = document.createElement('div');
    this.tooltipEl.className = 'map-tooltip';
    container.appendChild(this.tooltipEl);

    map.on('style.load', () => {
      this.styleReady = true;
      this.installAnchors();
      this.applyBuildings();
      for (const h of this.styleHooks) h();
      if (!this.ready) {
        this.ready = true;
        app.set({ mapReady: true });
      }
    });

    map.on('moveend', () => {
      const c = map.getCenter();
      setView({ center: [c.lng, c.lat], zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() });
    });

    map.on('mousemove', (e) => {
      this.lastMouse = { x: e.point.x, y: e.point.y, lng: e.lngLat.lng, lat: e.lngLat.lat };
      if (!this.raf) this.raf = requestAnimationFrame(() => this.onHoverFrame());
    });
    map.getCanvas().addEventListener('mouseleave', () => {
      this.lastMouse = null;
      this.clearHover();
    });
    map.on('click', (e) => {
      if (this.clickGuard?.()) return;
      this.onClick(e.point, [e.lngLat.lng, e.lngLat.lat]);
    });
    map.on('contextmenu', (e) => {
      e.preventDefault();
      if (this.clickGuard?.()) return;
      const oe = e.originalEvent as MouseEvent;
      this.contextHandler?.(oe.clientX, oe.clientY, [e.lngLat.lng, e.lngLat.lat]);
    });

    // Generated icons are lazily created on demand (survives basemap switches).
    map.setMissingStyleImageResolver((id) => {
      for (const p of this.imageProviders) if (p(id)) return;
    });

    map.on('error', (e) => {
      // Tile/network errors from third-party sources are noisy; log quietly.
      const msg = (e as unknown as { error?: { message?: string } }).error?.message ?? '';
      if (!/Failed to fetch|AbortError|aborted/i.test(msg)) console.warn('[map]', msg || e);
    });

    watch(app, (s) => s.basemap, (b) => this.setBasemap(b));
    watch(app, (s) => s.buildings3d, () => this.applyBuildings(true));
  }

  private imageProviders: Array<(id: string) => boolean> = [];
  addImageProvider(p: (id: string) => boolean) {
    this.imageProviders.push(p);
  }

  /** Register a hook run after every style (re)load: managers re-install their sources/layers. */
  onStyle(fn: () => void) {
    this.styleHooks.add(fn);
    if (this.ready && this.map.isStyleLoaded()) fn();
    return () => this.styleHooks.delete(fn);
  }

  onClickKind(kinds: InteractiveKind[], fn: ClickHandler) {
    this.clickHandlers.push({ kinds, fn });
  }

  setCoordsListener(fn: ((lng: number, lat: number) => void) | null) {
    this.coordsListener = fn;
  }

  registerInteractive(styleLayerId: string, info: InteractiveLayer) {
    this.interactive.set(styleLayerId, info);
  }
  unregisterInteractive(styleLayerId: string) {
    this.interactive.delete(styleLayerId);
  }

  private setBasemap(id: Basemap['id']) {
    const next = basemapById(id);
    if (next.id === this.basemap.id && this.ready) return;
    this.basemap = next;
    this.clearHover();
    this.styleReady = false;
    document.documentElement.dataset.basemap = next.dark ? 'dark' : 'light';
    // Full style swap; our managers re-install their sources/layers on 'style.load'.
    this.map.setStyle(next.style, { diff: false });
  }

  private installAnchors() {
    const map = this.map;
    if (!map.getSource('bp-anchor')) map.addSource('bp-anchor', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    for (const id of [ANCHOR_TRANSIT, ANCHOR_TOP]) {
      if (!map.getLayer(id)) map.addLayer({ id, type: 'circle', source: 'bp-anchor', paint: { 'circle-radius': 0 } });
    }
  }

  /** Insert below transit layers (generic overlays). */
  overlayBefore() {
    return this.map.getLayer(ANCHOR_TRANSIT) ? ANCHOR_TRANSIT : undefined;
  }

  private applyBuildings(toggled = false) {
    const map = this.map;
    if (!map || !this.styleReady) return; // re-applied on style.load
    const on = app.get().buildings3d;
    const layerId = 'bp-buildings-3d';
    if (on) {
      if (!map.getSource('bp-buildings')) {
        map.addSource('bp-buildings', { type: 'vector', url: BUILDINGS_TILEJSON, attribution: BUILDINGS_ATTRIBUTION });
      }
      if (!map.getLayer(layerId)) {
        const dark = this.basemap.dark;
        map.addLayer(
          {
            id: layerId,
            type: 'fill-extrusion',
            source: 'bp-buildings',
            'source-layer': 'building',
            minzoom: 13,
            filter: ['!=', ['get', 'hide_3d'], true],
            paint: {
              'fill-extrusion-color': dark
                ? ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 0], 0, '#1a2230', 60, '#24344a', 200, '#2f4c6e']
                : ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 0], 0, '#d9dde3', 200, '#aab4c3'],
              'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, ['coalesce', ['get', 'render_height'], 0]],
              'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
              'fill-extrusion-opacity': 0.85,
            },
          },
          this.overlayBefore(),
        );
      }
      if (toggled && map.getPitch() < 20) map.easeTo({ pitch: 55, duration: 800 });
    } else {
      if (map.getLayer(layerId)) map.removeLayer(layerId);
      if (toggled && map.getPitch() > 0) map.easeTo({ pitch: 0, duration: 600 });
    }
  }

  // ---- hover / tooltip ----
  private interactiveIds(): string[] {
    const ids: string[] = [];
    for (const id of this.interactive.keys()) if (this.map.getLayer(id)) ids.push(id);
    return ids;
  }

  private onHoverFrame() {
    this.raf = 0;
    const m = this.lastMouse;
    if (!m) return;
    this.coordsListener?.(m.lng, m.lat);
    if (this.clickGuard?.()) return this.clearHover();
    const ids = this.interactiveIds();
    if (!ids.length) return this.clearHover();
    let feats: MapGeoJSONFeature[] = [];
    try {
      feats = this.map.queryRenderedFeatures([m.x, m.y] as PointLike, { layers: ids });
    } catch {
      feats = [];
    }
    const f = feats[0];
    if (!f) return this.clearHover();
    const info = this.interactive.get(f.layer.id);
    this.map.getCanvas().style.cursor = 'pointer';
    // feature-state hover for generic layers
    if (info?.kind === 'generic' && f.id != null) {
      if (!this.hovered || this.hovered.id !== f.id || this.hovered.source !== f.source) {
        this.clearHoverState();
        this.hovered = { source: f.source, id: f.id };
        try {
          this.map.setFeatureState({ source: f.source, id: f.id }, { hover: true });
        } catch {
          /* source removed */
        }
      }
    } else this.clearHoverState();
    const html = info?.tooltip?.(f) ?? null;
    const el = this.tooltipEl!;
    if (html) {
      const extra = feats.length > 1 ? `<div class="tt-more">+${feats.length - 1} more here</div>` : '';
      el.innerHTML = html + extra;
      el.style.display = 'block';
      const cw = this.map.getContainer().clientWidth;
      const left = m.x + 14 + 260 > cw ? m.x - 14 - el.offsetWidth : m.x + 14;
      el.style.transform = `translate(${Math.round(left)}px, ${Math.round(m.y + 14)}px)`;
    } else el.style.display = 'none';
  }

  private clearHoverState() {
    if (this.hovered) {
      try {
        if (this.map.getSource(this.hovered.source)) this.map.setFeatureState(this.hovered, { hover: false });
      } catch {
        /* ignore */
      }
      this.hovered = null;
    }
  }

  private clearHover() {
    this.clearHoverState();
    if (this.tooltipEl) this.tooltipEl.style.display = 'none';
    if (this.map) this.map.getCanvas().style.cursor = '';
  }

  // ---- click picking ----
  private onClick(pt: { x: number; y: number }, lngLat: [number, number]) {
    const ids = this.interactiveIds();
    const r = 5;
    let feats: MapGeoJSONFeature[] = [];
    if (ids.length) {
      try {
        feats = this.map.queryRenderedFeatures(
          [
            [pt.x - r, pt.y - r],
            [pt.x + r, pt.y + r],
          ],
          { layers: ids },
        );
      } catch {
        feats = [];
      }
    }
    const byKind = new Map<InteractiveKind, MapGeoJSONFeature[]>();
    for (const f of feats) {
      const k = this.interactive.get(f.layer.id)?.kind;
      if (!k) continue;
      if (!byKind.has(k)) byKind.set(k, []);
      byKind.get(k)!.push(f);
    }
    const order: InteractiveKind[] = ['vehicle', 'event', 'marker', 'caseEntity', 'tripStop', 'stop', 'cluster', 'generic', 'aoi'];
    for (const k of order) {
      const list = byKind.get(k);
      if (!list?.length) continue;
      for (const h of this.clickHandlers) if (h.kinds.includes(k) && h.fn(k, list, lngLat)) return;
    }
    this.emptyClick?.(lngLat);
  }

  interactiveInfo(styleLayerId: string) {
    return this.interactive.get(styleLayerId);
  }
}

export const mapCtl = new MapController();

export function tooltipHtml(title: string, sub?: string, color?: string) {
  const sw = color ? `<span class="tt-swatch" style="background:${color}"></span>` : '';
  return `<div class="tt-title">${sw}${escapeHtml(title)}</div>${sub ? `<div class="tt-sub">${escapeHtml(sub)}</div>` : ''}`;
}
