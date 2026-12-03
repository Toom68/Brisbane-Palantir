// File-format helpers for downloadable council resources: zipped GeoJSON, KML/KMZ → GeoJSON, CSV → rows.
import yauzl from 'yauzl';
import { parse as parseCsvSync } from 'csv-parse/sync';
import type { FieldInfo } from '../../../../shared/types.ts';
import { type FC, type Feature, type Geometry, type Props, fieldsOf, pickTitle, stripHtml } from './util.ts';

// Extract the first zip entry whose name matches `re` (in memory; resources are size-capped by the caller).
export function unzipFirst(buf: Buffer, re: RegExp): Promise<{ name: string; data: Buffer } | null> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('bad zip'));
      let done = false;
      zip.on('entry', (entry: yauzl.Entry) => {
        if (done) return;
        if (!re.test(entry.fileName) || /\/$/.test(entry.fileName)) return zip.readEntry();
        done = true;
        zip.openReadStream(entry, (e2, stream) => {
          if (e2 || !stream) return reject(e2 ?? new Error('zip stream'));
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => {
            zip.close();
            resolve({ name: entry.fileName, data: Buffer.concat(chunks) });
          });
          stream.on('error', reject);
        });
      });
      zip.on('end', () => !done && resolve(null));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}

const isZip = (b: Buffer) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b;

// Normalise any GeoJSON payload (possibly zipped, possibly with non-WGS84 CRS we can't handle) to a FeatureCollection.
export async function geojsonFrom(buf: Buffer, fallbackTitle: string): Promise<FC> {
  let data = buf;
  if (isZip(buf)) {
    const e = await unzipFirst(buf, /\.(geo)?json$/i);
    if (!e) throw new Error('no GeoJSON inside zip');
    data = e.data;
  }
  const j = JSON.parse(data.toString('utf8'));
  const crs = JSON.stringify(j.crs ?? '');
  if (crs && /EPSG:+(28356|28355|7856|3857|900913)/.test(crs)) throw new Error(`unsupported CRS ${crs}`);
  const feats: Feature[] = (j.type === 'FeatureCollection' ? j.features : j.type === 'Feature' ? [j] : []).map((f: any) => ({
    type: 'Feature',
    ...(f.id != null ? { id: f.id } : {}),
    geometry: f.geometry ?? null,
    properties: { title: pickTitle(f.properties ?? {}, undefined, fallbackTitle), ...(f.properties ?? {}) },
  }));
  return { type: 'FeatureCollection', features: feats };
}

// ---- KML ------------------------------------------------------------------------------------------
const tagRe = (tag: string) => new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g');
const first = (s: string, tag: string) => {
  const m = tagRe(tag).exec(s);
  return m ? m[1] : undefined;
};
const all = (s: string, tag: string) => [...s.matchAll(tagRe(tag))].map((m) => m[1]);
const cdata = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
const coords = (s: string): number[][] =>
  s
    .trim()
    .split(/\s+/)
    .map((t) => t.split(',').slice(0, 2).map(Number))
    .filter((c) => c.length === 2 && c.every(Number.isFinite));

function kmlGeom(pm: string): Geometry {
  const parts: Geometry[] = [];
  for (const p of all(pm, 'Point')) {
    const c = coords(first(p, 'coordinates') ?? '');
    if (c[0]) parts.push({ type: 'Point', coordinates: c[0] });
  }
  for (const l of all(pm, 'LineString')) {
    const c = coords(first(l, 'coordinates') ?? '');
    if (c.length > 1) parts.push({ type: 'LineString', coordinates: c });
  }
  for (const pg of all(pm, 'Polygon')) {
    const outer = coords(first(first(pg, 'outerBoundaryIs') ?? '', 'coordinates') ?? '');
    const inner = all(pg, 'innerBoundaryIs').map((ib) => coords(first(ib, 'coordinates') ?? ''));
    if (outer.length > 3) parts.push({ type: 'Polygon', coordinates: [outer, ...inner.filter((r) => r.length > 3)] });
  }
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  const t = new Set(parts.map((p) => p!.type));
  if (t.size === 1 && t.has('Polygon')) return { type: 'MultiPolygon', coordinates: parts.map((p) => p!.coordinates) };
  if (t.size === 1 && t.has('LineString')) return { type: 'MultiLineString', coordinates: parts.map((p) => p!.coordinates) };
  return { type: 'GeometryCollection', geometries: parts };
}

export async function kmlFrom(buf: Buffer, fallbackTitle: string): Promise<FC> {
  let data = buf;
  if (isZip(buf)) {
    const e = await unzipFirst(buf, /\.kml$/i);
    if (!e) throw new Error('no KML inside KMZ');
    data = e.data;
  }
  const xml = data.toString('utf8');
  const features: Feature[] = [];
  for (const pm of all(xml, 'Placemark')) {
    const props: Props = {};
    for (const m of pm.matchAll(/<(?:\w+:)?(?:Data|SimpleData)\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/(?:\w+:)?(?:Data|SimpleData)>/g)) {
      const v = first(m[2], 'value') ?? m[2];
      props[m[1]] = stripHtml(cdata(v), 2000);
    }
    const name = first(pm, 'name');
    const desc = first(pm, 'description');
    const p: Props = { title: name ? stripHtml(cdata(name), 200) : pickTitle(props, undefined, fallbackTitle) };
    if (desc && !Object.keys(props).length) p.description = stripHtml(cdata(desc), 1000);
    features.push({ type: 'Feature', geometry: kmlGeom(pm), properties: { ...p, ...props } });
  }
  return { type: 'FeatureCollection', features };
}

// ---- CSV ------------------------------------------------------------------------------------------
export interface Table { fields: FieldInfo[]; rows: Props[] }
export function csvTable(buf: Buffer, maxRows = 200000): Table {
  const base = { columns: true, skip_empty_lines: true, bom: true, relax_column_count: true, relax_quotes: true, to: maxRows } as const;
  let rows: Props[];
  try {
    rows = parseCsvSync(buf, { ...base, trim: true }) as Props[];
  } catch {
    try {
      rows = parseCsvSync(buf, base) as Props[]; // messy quoting next to whitespace
    } catch {
      rows = parseCsvSync(buf, { ...base, quote: false }) as Props[];
    }
  }
  for (const r of rows)
    for (const k of Object.keys(r)) {
      const v = r[k];
      if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) && v.length < 15 && !/^0\d/.test(v)) r[k] = Number(v);
    }
  return { fields: fieldsOf(rows), rows };
}
