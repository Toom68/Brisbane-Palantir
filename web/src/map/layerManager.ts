import type { FeatureCollection, Geometry } from 'geojson';
import type {
  ExpressionSpecification,
  FilterSpecification,
  GeoJSONSource,
  GeoJSONSourceSpecification,
  LayerSpecification,
  MapGeoJSONFeature,
  RasterTileSource,
} from 'maplibre-gl';
import { getJson, HttpError } from '../api.ts';
import { layerColor } from '../lib/color.ts';
import { featureTitle } from '../lib/format.ts';
import { createLimiter, isAbort } from '../lib/limiter.ts';
import { watch } from '../lib/store.ts';
import { app, isTabular, setStatus, type ActiveLayer } from '../state/app.ts';
import type { PickRef } from '../state/dossier.ts';
import { openEntity } from '../state/nav.ts';
import { entityTypeForLayer } from '../lib/entity.ts';
import { CUSTOM_LAYERS } from '../state/catalog.ts';
import type { CatalogEntry } from '../types.ts';
import { mapCtl, tooltipHtml } from './controller.ts';
import { asFeatureCollection, bboxContains, bboxOf, emptyFC, geomStats, padBBox, type BBox } from './geo.ts';

const fetchLimit = createLimiter(5);
const CLUSTER_THRESHOLD = 2000;

const POLY: FilterSpecification = ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false];
const LINE: FilterSpecification = ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false];
const POINT: ExpressionSpecification = ['match', ['geometry-type'], ['Point', 'MultiPoint'], true, false];
const HOVER: ExpressionSpecification = ['boolean', ['feature-state', 'hover'], false];

type GeomKey = 'polygon' | 'line' | 'point';

export function entryColor(e: CatalogEntry) {
  return layerColor(e.id, e.color);
}

class LayerRuntime {
  readonly srcId: string;
  readonly prefix: string;
  readonly color: string;
  data: FeatureCollection | null = null;
  bbox: BBox | null = null;
  private geoms = new Set<GeomKey>();
  private clustered = false;
  private ctrl = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private fetchedBBox: BBox | null = null;
  private lastTruncated = false;
  private moveTimer: ReturnType<typeof setTimeout> | undefined;
  private remoteCtrl: AbortController | null = null;
  styleLayers: string[] = [];
  private stopped = false;

  constructor(
    public entry: CatalogEntry,
    public opts: ActiveLayer,
    private onInstalled: () => void = () => {},
  ) {
    this.srcId = `bp-src-${entry.id}`;
    this.prefix = `bp-l-${entry.id}`;
    this.color = entryColor(entry);
  }

  get isRaster() {
    return !!this.entry.raster?.tiles?.length;
  }

  start() {
    const e = this.entry;
    if (this.isRaster) {
      this.install();
      setStatus(e.id, { state: 'ready' });
      const r = e.refreshSeconds;
      if (r && r > 0) this.scheduleRasterRefresh(r);
      return;
    }
    if (!e.dataUrl) {
      setStatus(e.id, { state: 'error', error: 'No data URL' });
      return;
    }
    if (e.kind === 'remote-geo') {
      this.onMove();
    } else if (e.kind === 'live') {
      this.loadLive();
    } else {
      this.loadStatic();
    }
  }

  stop() {
    this.stopped = true;
    this.ctrl.abort();
    this.remoteCtrl?.abort();
    clearTimeout(this.timer);
    clearTimeout(this.moveTimer);
    this.uninstall();
    setStatus(this.entry.id, null);
  }

  private async fetchFC(url: string, signal: AbortSignal) {
    const json = await fetchLimit(() => getJson<unknown>(url, signal), signal);
    return asFeatureCollection(json);
  }

  private fail(err: unknown) {
    if (isAbort(err) || this.stopped) return;
    const msg = err instanceof HttpError && err.status === 404 ? 'Not available (404)' : err instanceof Error ? err.message : String(err);
    setStatus(this.entry.id, { state: 'error', error: msg });
  }

  private async loadStatic() {
    setStatus(this.entry.id, { state: 'loading' });
    try {
      const fc = await this.fetchFC(this.entry.dataUrl!, this.ctrl.signal);
      if (this.stopped) return;
      this.setData(fc);
    } catch (err) {
      this.fail(err);
    }
  }

  private async loadLive() {
    const first = !this.data;
    if (first) setStatus(this.entry.id, { state: 'loading' });
    try {
      if (!document.hidden || first) {
        const fc = await this.fetchFC(this.entry.dataUrl!, this.ctrl.signal);
        if (this.stopped) return;
        this.setData(fc);
      }
    } catch (err) {
      this.fail(err);
    }
    if (this.stopped) return;
    const secs = Math.max(5, this.entry.refreshSeconds ?? 60);
    this.timer = setTimeout(() => this.loadLive(), secs * 1000);
  }

  /** remote-geo: refetch by bbox on moveend (debounced by caller). */
  onMove() {
    if (this.entry.kind !== 'remote-geo' || this.stopped) return;
    const map = mapCtl.map;
    const minZoom = this.entry.minZoom ?? 0;
    if (map.getZoom() < minZoom) {
      this.remoteCtrl?.abort();
      if (this.data?.features.length) this.setData(emptyFC(), true);
      this.fetchedBBox = null;
      setStatus(this.entry.id, { state: 'zoom', minZoom, count: 0, truncated: false });
      return;
    }
    const b = map.getBounds();
    const view: BBox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    if (this.fetchedBBox && !this.lastTruncated && bboxContains(this.fetchedBBox, view)) return;
    const req = padBBox(view, 0.15).map((v) => v.toFixed(5)) as unknown as BBox;
    this.remoteCtrl?.abort();
    const ctrl = new AbortController();
    this.remoteCtrl = ctrl;
    this.ctrl.signal.addEventListener('abort', () => ctrl.abort());
    setStatus(this.entry.id, { state: 'loading' });
    const url = this.entry.dataUrl!;
    const sep = url.includes('?') ? '&' : '?';
    this.fetchFC(`${url}${sep}bbox=${req.join(',')}`, ctrl.signal)
      .then((fc) => {
        if (this.stopped || ctrl.signal.aborted) return;
        this.fetchedBBox = req.map(Number) as BBox;
        this.setData(fc);
      })
      .catch((e) => this.fail(e));
  }

  private setData(fc: FeatureCollection & { truncated?: boolean }, silent = false) {
    this.data = fc;
    this.bbox = null;
    const truncated = !!fc.truncated;
    this.lastTruncated = truncated;
    const stats = geomStats(fc);
    const map = mapCtl.map;
    const newGeoms: GeomKey[] = [];
    if (stats.polygon) newGeoms.push('polygon');
    if (stats.line) newGeoms.push('line');
    if (stats.point) newGeoms.push('point');
    const firstLoad = !map.getSource(this.srcId);
    if (firstLoad) {
      this.clustered = this.entry.kind !== 'remote-geo' && stats.point > CLUSTER_THRESHOLD && stats.line + stats.polygon === 0;
    }
    let changed = false;
    for (const g of newGeoms) {
      if (!this.geoms.has(g)) {
        this.geoms.add(g);
        changed = true;
      }
    }
    if (!mapCtl.styleReady) {
      /* style is reloading; the style hook re-installs from this.data */
    } else if (firstLoad || changed) this.install();
    else (map.getSource(this.srcId) as GeoJSONSource | undefined)?.setData(fc);
    if (!silent)
      setStatus(this.entry.id, {
        state: 'ready',
        count: fc.features.length,
        truncated,
        updated: Date.now(),
        error: undefined,
      });
  }

  /** (Re)create source and style layers from cached data. Safe to call repeatedly (e.g. after style reload). */
  install() {
    const map = mapCtl.map;
    if (!map || !mapCtl.styleReady) return; // style hook will call install()
    this.uninstall();
    const before = mapCtl.overlayBefore();
    const op = this.opts.opacity;
    const vis = this.opts.visible ? 'visible' : 'none';
    const add = (spec: LayerSpecification, interactive?: 'generic' | 'cluster') => {
      map.addLayer({ ...spec, layout: { ...(spec as { layout?: object }).layout, visibility: vis } } as LayerSpecification, before);
      this.styleLayers.push(spec.id);
      if (interactive) {
        mapCtl.registerInteractive(spec.id, {
          kind: interactive,
          layerId: this.entry.id,
          tooltip: (f) =>
            interactive === 'cluster'
              ? tooltipHtml(`${f.properties?.point_count_abbreviated ?? ''} features`, this.entry.title + ' · click to expand', this.color)
              : tooltipHtml(featureTitle(f.properties, this.entry.title), this.entry.title, this.color),
        });
      }
    };

    if (this.isRaster) {
      const r = this.entry.raster!;
      map.addSource(this.srcId, {
        type: 'raster',
        tiles: r.tiles,
        tileSize: r.tileSize ?? 256,
        minzoom: r.minzoom ?? 0,
        maxzoom: r.maxzoom ?? 18,
        attribution: r.attribution ?? this.entry.source,
      });
      add({ id: `${this.prefix}-raster`, type: 'raster', source: this.srcId, paint: { 'raster-opacity': this.rasterOpacity(op), 'raster-fade-duration': 0 } });
      this.onInstalled();
      return;
    }

    map.addSource(this.srcId, {
      type: 'geojson',
      data: this.data ?? emptyFC(),
      generateId: true,
      ...(this.clustered ? { cluster: true, clusterRadius: 45, clusterMaxZoom: 14 } : {}),
      attribution: this.entry.source,
    } as GeoJSONSourceSpecification);

    const c = this.colorExpr();
    if (this.geoms.has('polygon')) {
      add(
        {
          id: `${this.prefix}-fill`,
          type: 'fill',
          source: this.srcId,
          filter: POLY,
          paint: { 'fill-color': c, 'fill-opacity': this.fillOpacity(op) },
        },
        'generic',
      );
      add({
        id: `${this.prefix}-outline`,
        type: 'line',
        source: this.srcId,
        filter: POLY,
        paint: {
          'line-color': c,
          'line-opacity': 0.9 * op,
          'line-width': ['interpolate', ['linear'], ['zoom'], 10, ['case', HOVER, 2.5, 0.7], 16, ['case', HOVER, 3.5, 1.6]],
        },
      });
    }
    if (this.geoms.has('line')) {
      add(
        {
          id: `${this.prefix}-line`,
          type: 'line',
          source: this.srcId,
          filter: LINE,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': c,
            'line-opacity': 0.9 * op,
            'line-width': ['interpolate', ['linear'], ['zoom'], 9, ['case', HOVER, 3, 1.1], 13, ['case', HOVER, 4.5, 2], 17, ['case', HOVER, 7, 4]],
          },
        },
        'generic',
      );
    }
    if (this.geoms.has('point')) {
      const pointFilter: FilterSpecification = this.clustered ? ['all', ['!', ['has', 'point_count']], POINT] : POINT;
      if (this.clustered) {
        add(
          {
            id: `${this.prefix}-cluster`,
            type: 'circle',
            source: this.srcId,
            filter: ['has', 'point_count'],
            paint: {
              'circle-color': this.color,
              'circle-opacity': 0.28 * op,
              'circle-stroke-color': this.color,
              'circle-stroke-width': 1.2,
              'circle-stroke-opacity': 0.9 * op,
              'circle-radius': ['step', ['get', 'point_count'], 11, 50, 15, 250, 19, 1000, 24],
            },
          },
          'cluster',
        );
        add({
          id: `${this.prefix}-cluster-count`,
          type: 'symbol',
          source: this.srcId,
          filter: ['has', 'point_count'],
          layout: {
            'text-field': ['get', 'point_count_abbreviated'],
            'text-font': mapCtl.basemap.fontBold,
            'text-size': 10.5,
            'text-allow-overlap': true,
          },
          paint: { 'text-color': '#e6edf3', 'text-halo-color': 'rgba(0,0,0,0.6)', 'text-halo-width': 1, 'text-opacity': op },
        });
      }
      add(
        {
          id: `${this.prefix}-circle`,
          type: 'circle',
          source: this.srcId,
          filter: pointFilter,
          paint: {
            'circle-color': c,
            'circle-opacity': 0.92 * op,
            'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['case', HOVER, 5, 2.6], 12, ['case', HOVER, 7.5, 4.2], 16, ['case', HOVER, 10.5, 7]],
            'circle-stroke-color': ['case', HOVER, '#ffffff', 'rgba(5,8,12,0.85)'],
            'circle-stroke-width': ['case', HOVER, 2, 0.8],
            'circle-stroke-opacity': op,
          },
        },
        'generic',
      );
    }
    this.onInstalled();
  }

  private colorExpr(): ExpressionSpecification | string {
    // Live/transit providers may colour features individually (e.g. route colour, severity).
    if (['transit', 'feeds', 'qld'].includes(this.entry.provider)) {
      return ['to-color', ['get', 'color'], ['get', 'routeColor'], ['get', 'marker-color'], this.color] as ExpressionSpecification;
    }
    return this.color;
  }

  private rasterOpacity(op: number) {
    return (this.entry.raster?.opacity ?? 0.75) * op;
  }

  private fillOpacity(op: number): ExpressionSpecification {
    return ['case', HOVER, Math.min(1, 0.45 * op + 0.1), 0.16 * op];
  }

  uninstall() {
    const map = mapCtl.map;
    if (!map) return;
    for (const id of this.styleLayers) {
      mapCtl.unregisterInteractive(id);
      if (map.getLayer(id)) map.removeLayer(id);
    }
    this.styleLayers = [];
    if (map.getSource(this.srcId)) map.removeSource(this.srcId);
  }

  setOpacity(op: number) {
    this.opts = { ...this.opts, opacity: op };
    const map = mapCtl.map;
    for (const id of this.styleLayers) {
      if (!map.getLayer(id)) continue;
      if (id.endsWith('-raster')) map.setPaintProperty(id, 'raster-opacity', this.rasterOpacity(op));
      else if (id.endsWith('-fill')) map.setPaintProperty(id, 'fill-opacity', this.fillOpacity(op));
      else if (id.endsWith('-outline') || id.endsWith('-line')) map.setPaintProperty(id, 'line-opacity', 0.9 * op);
      else if (id.endsWith('-cluster')) {
        map.setPaintProperty(id, 'circle-opacity', 0.28 * op);
        map.setPaintProperty(id, 'circle-stroke-opacity', 0.9 * op);
      } else if (id.endsWith('-cluster-count')) map.setPaintProperty(id, 'text-opacity', op);
      else if (id.endsWith('-circle')) {
        map.setPaintProperty(id, 'circle-opacity', 0.92 * op);
        map.setPaintProperty(id, 'circle-stroke-opacity', op);
      }
    }
  }

  setVisible(v: boolean) {
    this.opts = { ...this.opts, visible: v };
    const map = mapCtl.map;
    for (const id of this.styleLayers) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none');
  }

  private scheduleRasterRefresh(secs: number) {
    this.timer = setTimeout(
      async () => {
        if (this.stopped) return;
        let tiles: string[] | null = null;
        // Providers may expose the latest frame via dataUrl ({ tileUrl } or { raster: { tiles } }).
        if (this.entry.dataUrl) {
          try {
            const j = await getJson<{ tileUrl?: string; raster?: { tiles?: string[] } }>(this.entry.dataUrl, this.ctrl.signal);
            if (j?.raster?.tiles?.length) tiles = j.raster.tiles;
            else if (typeof j?.tileUrl === 'string') tiles = [j.tileUrl];
          } catch {
            /* fall back to cache-busting */
          }
        }
        if (this.stopped) return;
        if (!tiles) tiles = this.entry.raster!.tiles.map((t) => `${t}${t.includes('?') ? '&' : '?'}_ts=${Math.floor(Date.now() / 1000)}`);
        const src = mapCtl.map.getSource(this.srcId) as RasterTileSource | undefined;
        try {
          src?.setTiles(tiles);
          this.entry = { ...this.entry, raster: { ...this.entry.raster!, tiles } };
        } catch {
          /* ignore */
        }
        setStatus(this.entry.id, { updated: Date.now() });
        this.scheduleRasterRefresh(secs);
      },
      Math.max(30, secs) * 1000,
    );
  }

  extent(): BBox | null {
    if (this.bbox) return this.bbox;
    if (!this.data?.features.length) return null;
    this.bbox = bboxOf(this.data);
    return this.bbox;
  }
}

/** Map a rendered (tile-clipped) feature back to the source feature via generateId index, verifying a property. */
function originalFeature(data: FeatureCollection | null | undefined, f: MapGeoJSONFeature) {
  if (!data || typeof f.id !== 'number') return null;
  const o = data.features[f.id];
  if (!o) return null;
  const rp = f.properties ?? {};
  for (const k of Object.keys(rp)) {
    const v = rp[k];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      return (o.properties as Record<string, unknown> | null)?.[k] === v ? o : null;
    }
  }
  return o;
}

class LayerManager {
  private runtimes = new Map<string, LayerRuntime>();
  private moveTimer: ReturnType<typeof setTimeout> | undefined;
  private orderKey = '';

  init() {
    mapCtl.onStyle(() => {
      for (const id of this.orderedIds()) this.runtimes.get(id)?.install();
      this.orderKey = '';
      this.reorder();
    });
    watch(app, (s) => s.active, () => this.sync());
    watch(app, (s) => s.catalogById, () => this.sync());
    watch(app, (s) => s.mapReady, () => this.sync());
    mapCtl.map.on('moveend', () => {
      clearTimeout(this.moveTimer);
      this.moveTimer = setTimeout(() => {
        for (const r of this.runtimes.values()) r.onMove();
      }, 250);
    });
    mapCtl.onClickKind(['cluster', 'generic'], (kind, feats, lngLat) => this.onClick(kind, feats, lngLat));
    this.sync();
  }

  private orderedIds() {
    return app
      .get()
      .active.map((a) => a.id)
      .filter((id) => this.runtimes.has(id));
  }

  private sync() {
    const s = app.get();
    if (!s.mapReady) return;
    const want = new Map(s.active.filter((a) => !CUSTOM_LAYERS.has(a.id)).map((a) => [a.id, a]));
    for (const [id, rt] of this.runtimes) {
      if (!want.has(id)) {
        rt.stop();
        this.runtimes.delete(id);
      }
    }
    for (const [id, a] of want) {
      const rt = this.runtimes.get(id);
      if (rt) {
        if (rt.opts.opacity !== a.opacity) rt.setOpacity(a.opacity);
        if (rt.opts.visible !== a.visible) rt.setVisible(a.visible);
        continue;
      }
      const entry = s.catalogById.get(id);
      if (!entry) {
        if (s.catalogState !== 'loading') setStatus(id, { state: 'error', error: 'Layer not in catalog' });
        continue;
      }
      if (isTabular(entry)) continue;
      const nrt = new LayerRuntime(entry, a, () => this.reorderSoon());
      this.runtimes.set(id, nrt);
      nrt.start();
    }
    this.reorder();
  }

  private reorderQueued = false;
  private reorderSoon() {
    if (this.reorderQueued) return;
    this.reorderQueued = true;
    queueMicrotask(() => {
      this.reorderQueued = false;
      this.reorder();
    });
  }

  /** Keep map stacking in sync with the active list (index 0 = top). */
  private reorder() {
    const ids = this.orderedIds();
    const key = ids.join('\n') + '|' + ids.map((id) => this.runtimes.get(id)!.styleLayers.length).join(',');
    if (key === this.orderKey) return;
    this.orderKey = key;
    const map = mapCtl.map;
    const before = mapCtl.overlayBefore();
    for (let i = ids.length - 1; i >= 0; i--) {
      for (const l of this.runtimes.get(ids[i])!.styleLayers) if (map.getLayer(l)) map.moveLayer(l, before);
    }
  }

  getRuntime(id: string) {
    return this.runtimes.get(id);
  }

  getData(id: string): FeatureCollection | null {
    return this.runtimes.get(id)?.data ?? null;
  }

  zoomTo(id: string) {
    const ext = this.runtimes.get(id)?.extent();
    if (!ext) return false;
    const [w, s, e, n] = ext;
    if (w === e && s === n) mapCtl.map.flyTo({ center: [w, s], zoom: 16 });
    else mapCtl.map.fitBounds([w, s, e, n], { padding: 60, maxZoom: 17, duration: 900 });
    return true;
  }

  private onClick(kind: string, feats: MapGeoJSONFeature[], lngLat: [number, number]) {
    if (kind === 'cluster') {
      const f = feats[0];
      const src = mapCtl.map.getSource(f.source) as GeoJSONSource | undefined;
      const cid = f.properties?.cluster_id;
      if (src && cid != null) {
        src.getClusterExpansionZoom(cid).then((z) => {
          const g = f.geometry;
          if (g.type === 'Point') mapCtl.map.easeTo({ center: g.coordinates as [number, number], zoom: Math.min(z + 0.2, 18) });
        });
      }
      return true;
    }
    const seen = new Set<string>();
    const picks: PickRef[] = [];
    const s = app.get();
    // keep active-layer order (top first)
    const rank = new Map(s.active.map((a, i) => [a.id, i]));
    const sorted = feats.slice().sort((a, b) => {
      const la = mapCtl.interactiveInfo(a.layer.id)?.layerId ?? '';
      const lb = mapCtl.interactiveInfo(b.layer.id)?.layerId ?? '';
      return (rank.get(la) ?? 99) - (rank.get(lb) ?? 99);
    });
    for (const f of sorted) {
      const layerId = mapCtl.interactiveInfo(f.layer.id)?.layerId;
      if (!layerId) continue;
      const dedupe = `${f.source}#${f.id ?? JSON.stringify(f.properties)}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      const rt = this.runtimes.get(layerId);
      const entry = rt?.entry ?? s.catalogById.get(layerId);
      const orig = originalFeature(rt?.data, f);
      const props = (orig?.properties ?? f.properties ?? {}) as Record<string, unknown>;
      const geom = orig?.geometry ?? (f.geometry as Geometry | null) ?? null;
      const pos: [number, number] = geom?.type === 'Point' ? [geom.coordinates[0], geom.coordinates[1]] : lngLat;
      const type = entityTypeForLayer(layerId);
      // Fusion feature ids: "<layerId>|<featureId>", or "<layerId>|@<lon>,<lat>" when the feature has no own id.
      const own = orig?.id ?? props.id ?? props.objectid ?? props.OBJECTID;
      const fk = own != null && own !== '' ? String(own) : `@${lngLat[0].toFixed(6)},${lngLat[1].toFixed(6)}`;
      const id = type === 'feature' ? `${layerId}|${fk}` : type === 'vehicle' ? String(props.id ?? fk) : fk;
      const layerTitle = entry?.title ?? layerId;
      picks.push({
        ref: { type, id, title: featureTitle(props, layerTitle), subtitle: layerTitle, lon: pos[0], lat: pos[1], layerId },
        props: { ...props, __geometry: geom },
        color: rt?.color,
        layerTitle,
      });
      if (picks.length >= 50) break;
    }
    if (!picks.length) return false;
    const top = picks[0];
    openEntity(top.ref, { props: top.props, picks: picks.length > 1 ? picks : undefined, fly: false, track: top.ref.type === 'vehicle' });
    return true;
  }
}

export const layerManager = new LayerManager();
