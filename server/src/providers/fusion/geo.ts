// Tiny hand-rolled geometry kit for the fusion layer: distances, bboxes, point-in-polygon, centroids.
// Polygons are stored as Ring[] / Ring[][] of flat [lon,lat] pairs; everything is planar at city scale.

export type LonLat = [number, number];
export type BBox = [number, number, number, number]; // w,s,e,n
export type Ring = LonLat[];
export type Poly = Ring[]; // outer ring + holes
export type MultiPoly = Poly[];
export type Geometry = { type: string; coordinates?: any; geometries?: Geometry[] } | null | undefined;

const R = 6371008.8, rad = Math.PI / 180;

// Haversine distance in metres.
export function dist(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export const inBox = (lon: number, lat: number, [w, s, e, n]: BBox) => lon >= w && lon <= e && lat >= s && lat <= n;
export const boxesTouch = (a: BBox, b: BBox) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
// bbox of a radius (m) around a point
export function around(lon: number, lat: number, m: number): BBox {
  const dLat = m / 111320, dLon = m / (111320 * Math.cos(lat * rad));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
}

export const validLonLat = (lon: unknown, lat: unknown): boolean =>
  typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lon === 0 && lat === 0);

// Normalise Polygon / MultiPolygon GeoJSON geometry to MultiPoly (null for anything else).
export function toMulti(g: Geometry): MultiPoly | null {
  if (!g) return null;
  if (g.type === 'Polygon') return [g.coordinates as Poly];
  if (g.type === 'MultiPolygon') return g.coordinates as MultiPoly;
  if (g.type === 'GeometryCollection') {
    const out = (g.geometries ?? []).flatMap((x) => toMulti(x) ?? []);
    return out.length ? out : null;
  }
  return null;
}

export function bboxOf(g: Geometry | MultiPoly): BBox | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const walk = (c: any) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number') {
      if (c[0] < w) w = c[0];
      if (c[0] > e) e = c[0];
      if (c[1] < s) s = c[1];
      if (c[1] > n) n = c[1];
    } else for (const x of c) walk(x);
  };
  if (Array.isArray(g)) walk(g);
  else if (g?.type === 'GeometryCollection') for (const x of g.geometries ?? []) walk(x?.coordinates);
  else walk(g?.coordinates);
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function inPoly(lon: number, lat: number, p: Poly): boolean {
  if (!p.length || !inRing(lon, lat, p[0])) return false;
  for (let i = 1; i < p.length; i++) if (inRing(lon, lat, p[i])) return false;
  return true;
}
export const inMulti = (lon: number, lat: number, m: MultiPoly) => m.some((p) => inPoly(lon, lat, p));

// Signed planar area of a ring in degrees² (shoelace).
const ringArea = (r: Ring) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2;
};
// Approximate area in km².
export function areaKm2(m: MultiPoly): number {
  let a = 0, lat = 0;
  for (const p of m) {
    a += Math.abs(ringArea(p[0])) - p.slice(1).reduce((s, h) => s + Math.abs(ringArea(h)), 0);
    lat = p[0][0]?.[1] ?? lat;
  }
  return a * 111.32 * 111.32 * Math.cos(lat * rad);
}

// Area-weighted centroid of the largest polygon; falls back to an interior sample if the centroid is outside.
export function centroid(m: MultiPoly): LonLat | null {
  let best: Poly | null = null, bestA = 0;
  for (const p of m) {
    const a = Math.abs(ringArea(p[0] ?? []));
    if (a > bestA) (bestA = a), (best = p);
  }
  if (!best) return null;
  const r = best[0];
  let cx = 0, cy = 0, a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const f = r[j][0] * r[i][1] - r[i][0] * r[j][1];
    cx += (r[j][0] + r[i][0]) * f;
    cy += (r[j][1] + r[i][1]) * f;
    a += f;
  }
  if (!a) return r[0] ?? null;
  const c: LonLat = [cx / (3 * a), cy / (3 * a)];
  if (inPoly(c[0], c[1], best)) return c;
  // concave shape: scan a horizontal line through the bbox centre for an inside point
  const b = bboxOf([best])!;
  for (let k = 1; k < 40; k++) {
    const y = b[1] + ((b[3] - b[1]) * (k % 2 ? 20 - (k >> 1) : 20 + (k >> 1))) / 40;
    for (let t = 1; t < 40; t++) {
      const x = b[0] + ((b[2] - b[0]) * t) / 40;
      if (inPoly(x, y, best)) return [x, y];
    }
  }
  return c;
}

// A representative [lon,lat] for any geometry (point, first vertex of lines, centroid of polygons).
export function repPoint(g: Geometry): LonLat | null {
  if (!g) return null;
  if (g.type === 'Point') return validLonLat(g.coordinates?.[0], g.coordinates?.[1]) ? [g.coordinates[0], g.coordinates[1]] : null;
  const m = toMulti(g);
  if (m) return centroid(m);
  if (g.type === 'GeometryCollection') {
    for (const x of g.geometries ?? []) {
      const p = repPoint(x);
      if (p) return p;
    }
    return null;
  }
  // MultiPoint / LineString / MultiLineString: middle-ish vertex
  const flat: LonLat[] = [];
  const walk = (c: any) => (Array.isArray(c) && typeof c[0] === 'number' ? flat.push([c[0], c[1]]) : Array.isArray(c) && c.forEach(walk));
  walk(g.coordinates);
  return flat.length ? flat[flat.length >> 1] : null;
}

// Minimum distance from a point to any vertex/segment of a geometry (cheap: vertices only, plus 0 when inside polygons).
export function distToGeom(lon: number, lat: number, g: Geometry): number {
  const m = toMulti(g);
  if (m && inMulti(lon, lat, m)) return 0;
  let best = Infinity;
  const walk = (c: any) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number') {
      const d = dist(lon, lat, c[0], c[1]);
      if (d < best) best = d;
    } else for (const x of c) walk(x);
  };
  if (g?.type === 'GeometryCollection') for (const x of g.geometries ?? []) walk(x?.coordinates);
  else walk(g?.coordinates);
  return best;
}

// Douglas-Peucker-free decimation: keep every k-th vertex so a ring has at most `max` points.
export function decimate(r: Ring, max: number): Ring {
  if (r.length <= max) return r;
  const k = Math.ceil(r.length / max);
  const out = r.filter((_, i) => i % k === 0);
  out.push(r[r.length - 1]);
  return out;
}

// Round coordinates to ~1 m to shrink payloads.
export const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
export const roundGeom = (m: MultiPoly, max = 400): MultiPoly => m.map((p) => p.map((r) => decimate(r, max).map(([x, y]) => [round6(x), round6(y)] as LonLat)));

// Fraction of polygon B's area inside polygon A, estimated on a grid over B's bbox.
export function overlapFraction(a: MultiPoly, aBox: BBox, b: MultiPoly, bBox: BBox, n = 16): number {
  if (!boxesTouch(aBox, bBox)) return 0;
  let inB = 0, inBoth = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const x = bBox[0] + ((bBox[2] - bBox[0]) * (i + 0.5)) / n, y = bBox[1] + ((bBox[3] - bBox[1]) * (j + 0.5)) / n;
      if (!inMulti(x, y, b)) continue;
      inB++;
      if (inBox(x, y, aBox) && inMulti(x, y, a)) inBoth++;
    }
  return inB ? inBoth / inB : 0;
}

export const bboxPoly = ([w, s, e, n]: BBox): MultiPoly => [[[[w, s], [e, s], [e, n], [w, n], [w, s]]]];
export const fmtDist = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

// Uniform grid hash over points for fast radius / bbox queries (cell ≈ 1.1 km).
export class Grid<T extends { lon: number; lat: number }> {
  private cells = new Map<number, T[]>();
  constructor(readonly items: T[] = [], private cell = 0.01) {
    for (const it of items) this.add(it);
  }
  private key = (cx: number, cy: number) => cx * 100000 + cy;
  add(it: T) {
    const k = this.key(Math.floor(it.lon / this.cell), Math.floor(it.lat / this.cell));
    const a = this.cells.get(k);
    if (a) a.push(it);
    else this.cells.set(k, [it]);
  }
  inBox([w, s, e, n]: BBox, fn: (t: T) => void) {
    const x0 = Math.floor(w / this.cell), x1 = Math.floor(e / this.cell), y0 = Math.floor(s / this.cell), y1 = Math.floor(n / this.cell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.cells.size * 2) {
      for (const it of this.items) if (inBox(it.lon, it.lat, [w, s, e, n])) fn(it);
      return;
    }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) for (const it of this.cells.get(this.key(x, y)) ?? []) if (inBox(it.lon, it.lat, [w, s, e, n])) fn(it);
  }
  // Items within m metres, nearest first, with distance.
  near(lon: number, lat: number, m: number, limit = Infinity): { item: T; d: number }[] {
    const out: { item: T; d: number }[] = [];
    this.inBox(around(lon, lat, m), (it) => {
      const d = dist(lon, lat, it.lon, it.lat);
      if (d <= m) out.push({ item: it, d });
    });
    out.sort((a, b) => a.d - b.d);
    return out.length > limit ? out.slice(0, limit) : out;
  }
}
