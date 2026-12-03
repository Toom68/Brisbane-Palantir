import type { Feature, FeatureCollection, Geometry, Position } from 'geojson';

export type BBox = [number, number, number, number];

export function emptyFC(): FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

/** Coerce arbitrary JSON into a FeatureCollection (or throw). */
export function asFeatureCollection(json: unknown): FeatureCollection & { truncated?: boolean } {
  if (!json || typeof json !== 'object') throw new Error('Invalid GeoJSON response');
  const j = json as Record<string, unknown>;
  if (j.type === 'FeatureCollection' && Array.isArray(j.features)) return j as unknown as FeatureCollection;
  if (Array.isArray(j.features)) return { ...(j as object), type: 'FeatureCollection', features: j.features } as FeatureCollection;
  if (j.type === 'Feature') return { type: 'FeatureCollection', features: [j as unknown as Feature] };
  if (Array.isArray(json)) {
    const feats = (json as unknown[]).filter((f) => f && typeof f === 'object' && (f as Feature).type === 'Feature') as Feature[];
    return { type: 'FeatureCollection', features: feats };
  }
  throw new Error('Response is not GeoJSON');
}

export interface GeomStats {
  point: number;
  line: number;
  polygon: number;
}

export function geomStats(fc: FeatureCollection): GeomStats {
  const s: GeomStats = { point: 0, line: 0, polygon: 0 };
  const visit = (g: Geometry | null | undefined) => {
    if (!g) return;
    switch (g.type) {
      case 'Point':
      case 'MultiPoint':
        s.point++;
        break;
      case 'LineString':
      case 'MultiLineString':
        s.line++;
        break;
      case 'Polygon':
      case 'MultiPolygon':
        s.polygon++;
        break;
      case 'GeometryCollection':
        g.geometries.forEach(visit);
        break;
    }
  };
  for (const f of fc.features) visit(f?.geometry);
  return s;
}

export function extendBBox(b: BBox, g: Geometry | null | undefined): BBox {
  if (!g) return b;
  const walk = (c: Position | Position[] | Position[][] | Position[][][]) => {
    if (typeof c[0] === 'number') {
      const [x, y] = c as Position;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        if (x < b[0]) b[0] = x;
        if (y < b[1]) b[1] = y;
        if (x > b[2]) b[2] = x;
        if (y > b[3]) b[3] = y;
      }
    } else for (const cc of c as Position[]) walk(cc);
  };
  if (g.type === 'GeometryCollection') g.geometries.forEach((gg) => extendBBox(b, gg));
  else walk(g.coordinates as Position[]);
  return b;
}

export function bboxOf(fc: FeatureCollection | Feature | Geometry): BBox | null {
  const b: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  if (fc.type === 'FeatureCollection') for (const f of fc.features) extendBBox(b, f.geometry);
  else if (fc.type === 'Feature') extendBBox(b, fc.geometry);
  else extendBBox(b, fc);
  return Number.isFinite(b[0]) ? b : null;
}

export function bboxContains(outer: BBox, inner: BBox) {
  return outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3];
}

export function padBBox(b: BBox, frac: number): BBox {
  const dx = (b[2] - b[0]) * frac;
  const dy = (b[3] - b[1]) * frac;
  return [b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy];
}

/** Representative coordinate of a geometry (first vertex / centroid-ish). */
export function representativePoint(g: Geometry | null | undefined): [number, number] | null {
  if (!g) return null;
  if (g.type === 'Point') return [g.coordinates[0], g.coordinates[1]];
  const b = bboxOf(g);
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null;
}

/** Equirectangular distance in metres (good enough for animation heuristics). */
export function distanceM(a: [number, number], b: [number, number]) {
  const R = 6371000;
  const lat = ((a[1] + b[1]) / 2) * (Math.PI / 180);
  const dx = (b[0] - a[0]) * (Math.PI / 180) * Math.cos(lat);
  const dy = (b[1] - a[1]) * (Math.PI / 180);
  return Math.sqrt(dx * dx + dy * dy) * R;
}

export function bearingDeg(a: [number, number], b: [number, number]) {
  const toR = Math.PI / 180;
  const y = Math.sin((b[0] - a[0]) * toR) * Math.cos(b[1] * toR);
  const x = Math.cos(a[1] * toR) * Math.sin(b[1] * toR) - Math.sin(a[1] * toR) * Math.cos(b[1] * toR) * Math.cos((b[0] - a[0]) * toR);
  return (Math.atan2(y, x) / toR + 360) % 360;
}

/** Ray-casting point-in-polygon for a single ring. */
export function pointInPolygon(pt: [number, number], ring: [number, number][] | number[][]): boolean {
  let inside = false;
  const [x, y] = pt;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0],
      yi = ring[i][1],
      xj = ring[j][0],
      yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Geodesic-ish circle polygon (closed ring) around a centre, radius in metres. */
export function circleRing(center: [number, number], radiusM: number, steps = 64): [number, number][] {
  const [lon, lat] = center;
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    ring.push([lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return ring;
}

export function fmtDistance(m: number | undefined | null): string {
  if (m == null || !Number.isFinite(m)) return '';
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10_000 ? 1 : 0)} km`;
}
