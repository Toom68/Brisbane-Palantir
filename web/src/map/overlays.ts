// Analyst overlays on the map: events, selection pulse + range rings, AOIs, markers, case entities, graticule, draw preview.
import type { Feature, FeatureCollection, LineString, Point, Polygon } from 'geojson';
import type { GeoJSONSource, LayerSpecification } from 'maplibre-gl';
import { entityKey, hasCoords, SEV_COLOR, SEV_RANK, TYPE_COLOR } from '../lib/entity.ts';
import { escapeHtml } from '../lib/format.ts';
import { watch } from '../lib/store.ts';
import { fmtAgo } from '../lib/time.ts';
import { aois } from '../state/aoi.ts';
import { app, mapVisible } from '../state/app.ts';
import { cases } from '../state/cases.ts';
import { activeTarget, dossierData, dossiers, targetCoords, targetKey, targetTitle } from '../state/dossier.ts';
import { filteredEvents, fusion } from '../state/fusion.ts';
import { openAoi, openEntity, openEvent } from '../state/nav.ts';
import { ui } from '../state/ui.ts';
import { ANCHOR_TOP, mapCtl, tooltipHtml } from './controller.ts';
import { circleRing, emptyFC, fmtDistance } from './geo.ts';
import { transitCtl } from './transit.ts';

const S = {
  grid: 'bp-o-grid',
  aoi: 'bp-o-aoi',
  draw: 'bp-o-draw',
  cases: 'bp-o-case',
  markers: 'bp-o-mk',
  events: 'bp-o-ev',
  rings: 'bp-o-rings',
  sel: 'bp-o-sel',
  geom: 'bp-o-geom',
};

const RINGS_M = [250, 500, 1000];

class Overlays {
  private raf = 0;
  private lastFrame = 0;
  private selPos: [number, number] | null = null;
  private pulseCount = 0;

  init() {
    mapCtl.onStyle(() => this.install());
    watch(fusion, (s) => s.events, () => this.drawEvents());
    watch(fusion, (s) => s.filter, () => this.drawEvents());
    watch(fusion, (s) => s.showOnMap, () => this.applyVisibility());
    watch(ui, (s) => s.overlays, () => {
      this.applyVisibility();
      this.drawGrid();
      this.drawSelection();
    });
    watch(ui, (s) => s.markers, () => this.drawMarkers());
    watch(aois, (s) => s.list, () => this.drawAois());
    watch(cases, (s) => s.cases, () => this.drawCases());
    watch(cases, (s) => s.activeId, () => this.drawCases());
    watch(cases, (s) => s.showOnMap, () => this.applyVisibility());
    watch(dossiers, () => activeTarget(), () => {
      this.drawSelection();
      this.drawGeometry();
    });
    watch(dossierData, (s) => s.map, () => this.drawGeometry());
    watch(app, (s) => s.view, () => this.kick());
    mapCtl.map.on('moveend', () => this.drawGrid());

    mapCtl.onClickKind(['event'], (_k, feats) => {
      const id = feats[0].properties?.id;
      const e = fusion.get().events.find((x) => x.id === id);
      if (!e) return false;
      openEvent(e, { fly: false });
      return true;
    });
    mapCtl.onClickKind(['caseEntity'], (_k, feats) => {
      const key = String(feats[0].properties?.key ?? '');
      for (const c of cases.get().cases)
        for (const ce of c.entities)
          if (entityKey(ce.ref) === key) {
            openEntity(ce.ref, { fly: false });
            return true;
          }
      return false;
    });
    mapCtl.onClickKind(['aoi'], (_k, feats) => {
      const a = aois.get().list.find((x) => x.id === feats[0].properties?.id);
      if (!a) return false;
      openAoi(a);
      return true;
    });
    this.kick();
  }

  private install() {
    const map = mapCtl.map;
    for (const id of Object.values(S)) if (!map.getSource(id)) map.addSource(id, { type: 'geojson', data: emptyFC() });
    const font = mapCtl.basemap.font;
    const fontBold = mapCtl.basemap.fontBold;
    const dark = mapCtl.basemap.dark;
    const halo = dark ? 'rgba(4,7,11,0.92)' : 'rgba(255,255,255,0.95)';
    const text = dark ? '#e2e8f0' : '#0f172a';
    const layers: LayerSpecification[] = [
      { id: 'bp-o-grid', type: 'line', source: S.grid, paint: { 'line-color': dark ? '#3d8bfd' : '#1e3a8a', 'line-opacity': 0.16, 'line-width': 0.8 } },
      {
        id: 'bp-o-grid-label',
        type: 'symbol',
        source: S.grid,
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 600, 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 9.5, 'text-keep-upright': true },
        paint: { 'text-color': dark ? '#5b7aa6' : '#1e3a8a', 'text-halo-color': halo, 'text-halo-width': 1 },
      },
      {
        id: 'bp-o-aoi-fill',
        type: 'fill',
        source: S.aoi,
        paint: { 'fill-color': ['case', ['get', 'watch'], '#f59e0b', '#3d8bfd'], 'fill-opacity': 0.06 },
      },
      {
        id: 'bp-o-aoi-line',
        type: 'line',
        source: S.aoi,
        paint: { 'line-color': ['case', ['get', 'watch'], '#f59e0b', '#3d8bfd'], 'line-width': 1.4, 'line-dasharray': [3, 2], 'line-opacity': 0.9 },
      },
      {
        id: 'bp-o-aoi-label',
        type: 'symbol',
        source: S.aoi,
        layout: { 'text-field': ['get', 'name'], 'text-font': fontBold, 'text-size': 10.5, 'text-letter-spacing': 0.12, 'symbol-placement': 'point' },
        paint: { 'text-color': ['case', ['get', 'watch'], '#fbbf24', '#93c5fd'], 'text-halo-color': halo, 'text-halo-width': 1.4 },
      },
      { id: 'bp-o-draw-fill', type: 'fill', source: S.draw, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': '#3d8bfd', 'fill-opacity': 0.12 } },
      { id: 'bp-o-draw-line', type: 'line', source: S.draw, paint: { 'line-color': '#60a5fa', 'line-width': 1.6, 'line-dasharray': [2, 1.5] } },
      {
        id: 'bp-o-draw-pts',
        type: 'circle',
        source: S.draw,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 4, 'circle-color': '#0b0f14', 'circle-stroke-color': '#60a5fa', 'circle-stroke-width': 1.6 },
      },
      {
        id: 'bp-o-draw-label',
        type: 'symbol',
        source: S.draw,
        filter: ['has', 'label'],
        layout: { 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 11, 'text-offset': [0, -1.2], 'text-allow-overlap': true },
        paint: { 'text-color': '#93c5fd', 'text-halo-color': halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'bp-o-rings',
        type: 'line',
        source: S.rings,
        paint: { 'line-color': '#3d8bfd', 'line-opacity': ['interpolate', ['linear'], ['get', 'r'], 250, 0.8, 1000, 0.5], 'line-width': 1.2, 'line-dasharray': [4, 3] },
      },
      {
        id: 'bp-o-rings-label',
        type: 'symbol',
        source: S.rings,
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 2000, 'text-field': ['get', 'label'], 'text-font': font, 'text-size': 9.5, 'text-allow-overlap': true },
        paint: { 'text-color': '#7fb0ff', 'text-halo-color': halo, 'text-halo-width': 1.2 },
      },
      {
        id: 'bp-o-case',
        type: 'circle',
        source: S.cases,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 15, 8],
          'circle-color': 'rgba(11,15,20,0.85)',
          'circle-stroke-color': ['get', 'color'],
          'circle-stroke-width': 2,
        },
      },
      {
        id: 'bp-o-case-label',
        type: 'symbol',
        source: S.cases,
        layout: {
          'text-field': ['get', 'label'],
          'text-font': fontBold,
          'text-size': 10.5,
          'text-anchor': 'left',
          'text-offset': [1, 0],
          'text-max-width': 14,
          'text-optional': true,
        },
        paint: { 'text-color': '#fcd34d', 'text-halo-color': halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'bp-o-mk',
        type: 'circle',
        source: S.markers,
        paint: { 'circle-radius': 5, 'circle-color': '#f59e0b', 'circle-stroke-color': '#0b0f14', 'circle-stroke-width': 2 },
      },
      {
        id: 'bp-o-mk-label',
        type: 'symbol',
        source: S.markers,
        layout: { 'text-field': ['get', 'label'], 'text-font': fontBold, 'text-size': 10.5, 'text-offset': [0, -1.3], 'text-allow-overlap': true },
        paint: { 'text-color': '#fbbf24', 'text-halo-color': halo, 'text-halo-width': 1.4 },
      },
      {
        id: 'bp-o-ev-pulse',
        type: 'circle',
        source: S.events,
        filter: ['>=', ['get', 'rank'], 3],
        paint: {
          'circle-radius': 10,
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-color': ['get', 'color'],
          'circle-stroke-width': 1.5,
          'circle-stroke-opacity': 0.6,
          'circle-pitch-alignment': 'map',
        },
      },
      {
        id: 'bp-o-ev',
        type: 'circle',
        source: S.events,
        layout: { 'circle-sort-key': ['get', 'rank'] },
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, ['+', 2.5, ['*', ['get', 'rank'], 0.6]], 14, ['+', 5, ['get', 'rank']]],
          'circle-color': ['get', 'color'],
          'circle-opacity': ['case', ['get', 'fresh'], 1, ['==', ['get', 'rank'], 0], 0.45, 0.85],
          'circle-stroke-color': ['case', ['get', 'aoi'], '#fbbf24', 'rgba(4,7,11,0.9)'],
          'circle-stroke-width': ['case', ['get', 'aoi'], 2, 1.2],
        },
      },
      {
        id: 'bp-o-geom-fill',
        type: 'fill',
        source: S.geom,
        filter: ['match', ['geometry-type'], ['Polygon', 'MultiPolygon'], true, false],
        paint: { 'fill-color': '#3d8bfd', 'fill-opacity': 0.1 },
      },
      {
        id: 'bp-o-geom-line',
        type: 'line',
        source: S.geom,
        filter: ['match', ['geometry-type'], ['Point', 'MultiPoint'], false, true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': '#60a5fa', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.6, 16, 3], 'line-opacity': 0.9 },
      },
      {
        id: 'bp-o-sel-pulse',
        type: 'circle',
        source: S.sel,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 12, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#3d8bfd', 'circle-stroke-width': 2, 'circle-stroke-opacity': 0.8, 'circle-pitch-alignment': 'map' },
      },
      {
        id: 'bp-o-sel',
        type: 'circle',
        source: S.sel,
        filter: ['==', ['geometry-type'], 'Point'],
        paint: { 'circle-radius': 3.5, 'circle-color': '#3d8bfd', 'circle-stroke-color': '#e0ecff', 'circle-stroke-width': 1.2 },
      },
      {
        id: 'bp-o-sel-label',
        type: 'symbol',
        source: S.sel,
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': fontBold,
          'text-size': 11,
          'text-anchor': 'left',
          'text-offset': [1.6, -0.9],
          // Always shown, but reserves its space so stop/feature labels move or hide instead of overlapping it.
          'text-allow-overlap': true,
          'text-max-width': 18,
        },
        paint: { 'text-color': text, 'text-halo-color': halo, 'text-halo-width': 1.6 },
      },
    ];
    for (const l of layers) if (!map.getLayer(l.id)) map.addLayer(l, ANCHOR_TOP);

    mapCtl.registerInteractive('bp-o-ev', {
      kind: 'event',
      tooltip: (f) => {
        const p = f.properties as Record<string, unknown>;
        return `<div class="tt-title"><span class="tt-swatch" style="background:${p.color}"></span>${escapeHtml(String(p.title))}</div><div class="tt-sub">${escapeHtml(String(p.severity).toUpperCase())} · ${escapeHtml(String(p.category))} · ${escapeHtml(fmtAgo(Number(p.time) * 1000))}</div>`;
      },
    });
    mapCtl.registerInteractive('bp-o-case', { kind: 'caseEntity', tooltip: (f) => tooltipHtml(String(f.properties?.label), 'Investigation entity', String(f.properties?.color)) });
    mapCtl.registerInteractive('bp-o-mk', { kind: 'marker', tooltip: (f) => tooltipHtml(String(f.properties?.label), 'Marker') });
    mapCtl.registerInteractive('bp-o-aoi-fill', { kind: 'aoi', tooltip: (f) => tooltipHtml(String(f.properties?.name), f.properties?.watch ? 'Watched AOI · click for report' : 'AOI · click for report', '#3d8bfd') });

    this.applyVisibility();
    this.drawEvents();
    this.drawAois();
    this.drawMarkers();
    this.drawCases();
    this.drawGrid();
    this.drawSelection();
    this.geomKey = '';
    this.drawGeometry();
  }

  private set(id: string, data: FeatureCollection) {
    (mapCtl.map?.getSource(id) as GeoJSONSource | undefined)?.setData(data);
  }

  private applyVisibility() {
    const map = mapCtl.map;
    if (!mapCtl.styleReady) return;
    const o = ui.get().overlays;
    const vis = (ids: string[], on: boolean) => {
      for (const id of ids) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    };
    vis(['bp-o-grid', 'bp-o-grid-label'], o.grid);
    vis(['bp-o-ev', 'bp-o-ev-pulse'], fusion.get().showOnMap && o.events);
    vis(['bp-o-rings', 'bp-o-rings-label'], o.rings);
    vis(['bp-o-case', 'bp-o-case-label'], cases.get().showOnMap);
  }

  drawEvents() {
    const s = fusion.get();
    const feats: Feature<Point>[] = [];
    for (const e of filteredEvents(s)) {
      if (!hasCoords(e)) continue;
      feats.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [e.lon, e.lat] },
        properties: {
          id: e.id,
          title: e.title,
          severity: e.severity,
          category: e.category,
          time: e.time,
          rank: e.active === false ? 0 : (SEV_RANK[e.severity] ?? 0),
          color: SEV_COLOR[e.severity] ?? '#64748b',
          fresh: s.fresh.has(e.id),
          aoi: s.aoiHits.has(e.id),
        },
      });
    }
    this.pulseCount = feats.filter((f) => (f.properties!.rank as number) >= 3).length;
    this.set(S.events, { type: 'FeatureCollection', features: feats });
  }

  private drawAois() {
    const feats: Feature<Polygon>[] = aois.get().list.map((a) => ({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [a.polygon] },
      properties: { id: a.id, name: a.name, watch: a.watch },
    }));
    this.set(S.aoi, { type: 'FeatureCollection', features: feats });
  }

  private drawMarkers() {
    this.set(S.markers, {
      type: 'FeatureCollection',
      features: ui.get().markers.map((m) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [m.lon, m.lat] }, properties: { id: m.id, label: m.label } })),
    });
  }

  private drawCases() {
    const s = cases.get();
    const c = s.cases.find((x) => x.id === s.activeId);
    const feats: Feature<Point>[] = [];
    for (const ce of c?.entities ?? []) {
      if (!hasCoords(ce.ref)) continue;
      feats.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [ce.ref.lon, ce.ref.lat] },
        properties: { key: entityKey(ce.ref), label: ce.ref.title, color: TYPE_COLOR[ce.ref.type] ?? '#94a3b8' },
      });
    }
    this.set(S.cases, { type: 'FeatureCollection', features: feats });
  }

  /** Graticule sized to the view. */
  private drawGrid() {
    if (!ui.get().overlays.grid || !mapCtl.map) return this.set(S.grid, emptyFC());
    const b = mapCtl.map.getBounds();
    const span = Math.max(b.getEast() - b.getWest(), b.getNorth() - b.getSouth());
    const steps = [10, 5, 2, 1, 0.5, 0.25, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];
    const step = steps.find((s) => span / s >= 5) ?? 0.001;
    const dp = step >= 1 ? 0 : step >= 0.1 ? 1 : step >= 0.01 ? 2 : 3;
    const feats: Feature<LineString>[] = [];
    const w = Math.floor(b.getWest() / step) * step;
    const e = Math.ceil(b.getEast() / step) * step;
    const so = Math.floor(b.getSouth() / step) * step;
    const n = Math.ceil(b.getNorth() / step) * step;
    for (let x = w; x <= e + 1e-9; x += step)
      feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[x, so], [x, n]] }, properties: { label: `${Math.abs(x).toFixed(dp)}°${x >= 0 ? 'E' : 'W'}` } });
    for (let y = so; y <= n + 1e-9; y += step)
      feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[w, y], [e, y]] }, properties: { label: `${Math.abs(y).toFixed(dp)}°${y >= 0 ? 'N' : 'S'}` } });
    this.set(S.grid, { type: 'FeatureCollection', features: feats });
  }

  /** Highlight the active dossier's geometry (suburb polygon, outage area, route shape…). */
  private geomKey = '';
  private drawGeometry() {
    const t = activeTarget();
    const key = t ? targetKey(t) : '';
    const g = key ? dossierData.get().map.get(key)?.dossier?.geometry : null;
    const sig = g ? `${key}:${g.type}` : '';
    if (sig === this.geomKey) return;
    this.geomKey = sig;
    if (!g || g.type === 'Point') return this.set(S.geom, emptyFC());
    this.set(S.geom, { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: g, properties: {} }] });
  }

  /** Draw-tool preview (called by draw.ts). */
  setDraft(fc: FeatureCollection) {
    this.set(S.draw, fc);
  }

  private currentSelection(): { pos: [number, number] | null; label: string } {
    const t = activeTarget();
    if (!t) return { pos: null, label: '' };
    let pos = targetCoords(t);
    if (t.kind === 'entity' && t.ref.type === 'vehicle') pos = transitCtl.getPosition(t.ref.id) ?? pos;
    if (t.kind === 'aoi') return { pos: null, label: '' };
    return { pos, label: targetTitle(t).slice(0, 48) };
  }

  private drawSelection() {
    const { pos, label } = this.currentSelection();
    this.selPos = pos;
    this.writeSelection(pos, label);
    this.kick();
  }

  private writeSelection(pos: [number, number] | null, label: string) {
    if (!pos) {
      this.set(S.sel, emptyFC());
      this.set(S.rings, emptyFC());
      return;
    }
    this.set(S.sel, { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: pos }, properties: { label } }] });
    if (ui.get().overlays.rings) {
      this.set(S.rings, {
        type: 'FeatureCollection',
        features: RINGS_M.map((r) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: circleRing(pos, r, 96) }, properties: { r, label: fmtDistance(r) } })),
      });
    } else this.set(S.rings, emptyFC());
  }

  private kick() {
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  /** ~20 fps: pulse animation + tracking moving selections (vehicles). */
  private frame(t: number) {
    this.raf = 0;
    if (!mapVisible() || document.hidden) {
      setTimeout(() => this.kick(), 500);
      return;
    }
    if (t - this.lastFrame >= 50 && mapCtl.styleReady) {
      this.lastFrame = t;
      const map = mapCtl.map;
      const ph = (t % 1600) / 1600;
      const z = map.getZoom();
      const base = z < 11 ? 8 : z < 14 ? 11 : 14;
      if (map.getLayer('bp-o-sel-pulse') && this.selPos) {
        map.setPaintProperty('bp-o-sel-pulse', 'circle-radius', base + ph * base * 1.6);
        map.setPaintProperty('bp-o-sel-pulse', 'circle-stroke-opacity', 0.9 * (1 - ph));
      }
      if (map.getLayer('bp-o-ev-pulse') && this.pulseCount && fusion.get().showOnMap && ui.get().overlays.events) {
        const p2 = (t % 2200) / 2200;
        map.setPaintProperty('bp-o-ev-pulse', 'circle-radius', 6 + p2 * 18);
        map.setPaintProperty('bp-o-ev-pulse', 'circle-stroke-opacity', 0.75 * (1 - p2));
      }
      // follow moving vehicles
      const tgt = activeTarget();
      if (tgt?.kind === 'entity' && tgt.ref.type === 'vehicle') {
        const p = transitCtl.getPosition(tgt.ref.id);
        if (p && (!this.selPos || p[0] !== this.selPos[0] || p[1] !== this.selPos[1])) {
          this.selPos = p;
          this.writeSelection(p, targetTitle(tgt).slice(0, 48));
        }
      }
    }
    this.kick();
  }
}

export const overlays = new Overlays();
