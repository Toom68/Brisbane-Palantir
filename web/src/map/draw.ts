// AOI drawing tools (rectangle, polygon, radius circle) implemented directly on MapLibre events.
import type { Feature, FeatureCollection } from 'geojson';
import type { MapMouseEvent } from 'maplibre-gl';
import { watch } from '../lib/store.ts';
import { addAoi } from '../state/aoi.ts';
import { openAoi } from '../state/nav.ts';
import { ui, type DrawMode } from '../state/ui.ts';
import { mapCtl } from './controller.ts';
import { circleRing, distanceM, emptyFC, fmtDistance } from './geo.ts';
import { overlays } from './overlays.ts';

type P = [number, number];

class DrawTool {
  private mode: DrawMode = null;
  private start: P | null = null;
  private cur: P | null = null;
  private pts: P[] = [];
  private dragging = false;

  init() {
    const map = mapCtl.map;
    mapCtl.clickGuard = () => this.mode !== null;
    watch(ui, (s) => s.draw, (m) => this.setMode(m));
    map.on('mousedown', (e) => this.down(e));
    map.on('mousemove', (e) => this.move(e));
    map.on('mouseup', (e) => this.up(e));
    map.on('click', (e) => this.click(e));
    map.on('dblclick', (e) => {
      if (this.mode === 'polygon') {
        e.preventDefault();
        this.finishPolygon();
      }
    });
    window.addEventListener('keydown', (e) => {
      if (!this.mode) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        ui.set({ draw: null });
      } else if (e.key === 'Enter' && this.mode === 'polygon') this.finishPolygon();
      else if (e.key === 'Backspace' && this.mode === 'polygon' && this.pts.length) {
        this.pts.pop();
        this.render();
      }
    }, true);
  }

  private setMode(m: DrawMode) {
    const map = mapCtl.map;
    this.mode = m;
    this.start = this.cur = null;
    this.pts = [];
    this.dragging = false;
    map.getCanvas().classList.toggle('drawing', !!m);
    if (m) {
      map.doubleClickZoom.disable();
      if (m !== 'polygon') map.dragPan.disable();
    } else {
      map.doubleClickZoom.enable();
      map.dragPan.enable();
    }
    this.render();
  }

  private ll(e: MapMouseEvent): P {
    return [e.lngLat.lng, e.lngLat.lat];
  }

  private down(e: MapMouseEvent) {
    if (!this.mode || this.mode === 'polygon' || e.originalEvent.button !== 0) return;
    e.preventDefault();
    this.start = this.cur = this.ll(e);
    this.dragging = true;
  }

  private move(e: MapMouseEvent) {
    if (!this.mode) return;
    this.cur = this.ll(e);
    if (this.dragging || (this.mode === 'polygon' && this.pts.length)) this.render();
  }

  private up(e: MapMouseEvent) {
    if (!this.dragging || !this.start) return;
    this.dragging = false;
    const end = this.ll(e);
    const a = this.start;
    if (this.mode === 'rect') {
      if (Math.abs(end[0] - a[0]) < 1e-5 || Math.abs(end[1] - a[1]) < 1e-5) return this.render();
      const ring: P[] = [a, [end[0], a[1]], end, [a[0], end[1]], a];
      this.commit('rect', ring);
    } else if (this.mode === 'circle') {
      const r = distanceM(a, end);
      if (r < 20) return this.render();
      this.commit('circle', circleRing(a, r, 72), a, r);
    }
  }

  private click(e: MapMouseEvent) {
    if (this.mode !== 'polygon') return;
    const p = this.ll(e);
    // close when clicking near the first vertex
    if (this.pts.length >= 3) {
      const first = mapCtl.map.project(this.pts[0]);
      if (Math.hypot(first.x - e.point.x, first.y - e.point.y) < 10) return this.finishPolygon();
    }
    this.pts.push(p);
    this.render();
  }

  private finishPolygon() {
    // a dblclick also fires two clicks: drop the duplicate trailing vertex
    const pts = this.pts.filter((p, i, arr) => i === 0 || p[0] !== arr[i - 1][0] || p[1] !== arr[i - 1][1]);
    if (pts.length < 3) return;
    this.commit('polygon', [...pts, pts[0]]);
  }

  private commit(shape: 'rect' | 'polygon' | 'circle', ring: P[], center?: P, radiusM?: number) {
    const aoi = addAoi({ shape, polygon: ring, center, radiusM });
    ui.set({ draw: null });
    openAoi(aoi);
  }

  private render() {
    const feats: Feature[] = [];
    const m = this.mode;
    if (m === 'rect' && this.start && this.cur && this.dragging) {
      const [a, b] = [this.start, this.cur];
      feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[a, [b[0], a[1]], b, [a[0], b[1]], a]] }, properties: {} });
      const w = distanceM(a, [b[0], a[1]]);
      const h = distanceM(a, [a[0], b[1]]);
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: b }, properties: { label: `${fmtDistance(w)} × ${fmtDistance(h)}` } });
    } else if (m === 'circle' && this.start && this.cur && this.dragging) {
      const r = distanceM(this.start, this.cur);
      feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [circleRing(this.start, r, 72)] }, properties: {} });
      feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [this.start, this.cur] }, properties: {} });
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: this.start }, properties: {} });
      feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: this.cur }, properties: { label: `r ${fmtDistance(r)}` } });
    } else if (m === 'polygon' && this.pts.length) {
      const line = this.cur ? [...this.pts, this.cur] : this.pts;
      if (line.length >= 3) feats.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...line, line[0]]] }, properties: {} });
      feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: {} });
      for (const p of this.pts) feats.push({ type: 'Feature', geometry: { type: 'Point', coordinates: p }, properties: {} });
    }
    overlays.setDraft(feats.length ? ({ type: 'FeatureCollection', features: feats } as FeatureCollection) : emptyFC());
  }
}

export const drawTool = new DrawTool();
