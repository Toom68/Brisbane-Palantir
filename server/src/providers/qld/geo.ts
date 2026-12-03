// Tiny KML -> GeoJSON converter and bbox clipping helpers (no native deps).
import type { BBox, FC } from './types.ts';

const plain = (s: string, max: number) => s.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || undefined;

const coords = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .map((t) => t.split(',').slice(0, 2).map(Number))
    .filter((c) => c.length === 2 && c.every(Number.isFinite));
const text = (s: string) => s.replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();

export function kmlToGeoJSON(kml: string): FC {
  const features: any[] = [];
  for (const m of kml.matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)) {
    const body = m[1];
    const props: Record<string, unknown> = {};
    const name = body.match(/<name>([\s\S]*?)<\/name>/)?.[1];
    if (name) props.name = text(name);
    for (const d of body.matchAll(/<Data name="([^"]+)"[^>]*>\s*<value>([\s\S]*?)<\/value>/g)) props[d[1]] = text(d[2]);
    for (const d of body.matchAll(/<SimpleData name="([^"]+)"[^>]*>([\s\S]*?)<\/SimpleData>/g)) props[d[1]] = text(d[2]);
    const desc = body.match(/<description>([\s\S]*?)<\/description>/)?.[1];
    if (desc && Object.keys(props).length <= 1) props.description = plain(text(desc), 1000);
    const pts = [...body.matchAll(/<Point\b[^>]*>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)].map((x) => coords(x[1])[0]).filter(Boolean);
    const lines = [...body.matchAll(/<LineString\b[^>]*>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/g)].map((x) => coords(x[1]));
    const polys = [...body.matchAll(/<Polygon\b[^>]*>([\s\S]*?)<\/Polygon>/g)].map((x) =>
      [...x[1].matchAll(/<coordinates>([\s\S]*?)<\/coordinates>/g)].map((c) => coords(c[1])),
    );
    const geoms: any[] = [];
    if (pts.length) geoms.push(pts.length === 1 ? { type: 'Point', coordinates: pts[0] } : { type: 'MultiPoint', coordinates: pts });
    if (lines.length) geoms.push(lines.length === 1 ? { type: 'LineString', coordinates: lines[0] } : { type: 'MultiLineString', coordinates: lines });
    if (polys.length) geoms.push(polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys });
    if (!geoms.length) continue;
    features.push({ type: 'Feature', geometry: geoms.length === 1 ? geoms[0] : { type: 'GeometryCollection', geometries: geoms }, properties: props });
  }
  return { type: 'FeatureCollection', features };
}

function extent(g: any, b = [Infinity, Infinity, -Infinity, -Infinity]): number[] {
  if (!g) return b;
  if (g.type === 'GeometryCollection') {
    for (const x of g.geometries) extent(x, b);
    return b;
  }
  const walk = (c: any) => {
    if (typeof c[0] === 'number') {
      b[0] = Math.min(b[0], c[0]);
      b[1] = Math.min(b[1], c[1]);
      b[2] = Math.max(b[2], c[0]);
      b[3] = Math.max(b[3], c[1]);
    } else for (const x of c) walk(x);
  };
  walk(g.coordinates ?? []);
  return b;
}

export const intersects = (g: any, [w, s, e, n]: BBox) => {
  const b = extent(g);
  return b[0] <= e && b[2] >= w && b[1] <= n && b[3] >= s;
};

export const clip = (fc: FC, bbox: BBox): FC => ({ type: 'FeatureCollection', features: (fc.features ?? []).filter((f) => intersects(f.geometry, bbox)) });
