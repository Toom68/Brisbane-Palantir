// Upstream fetchers used at request time (remote-geo) and by the qld-geo DiskCache loader (static-geo).
import { fetchWithTimeout } from '../../lib/http.ts';
import { arcgisQuery } from './arcgis.ts';
import { ckanPoints } from './ckan.ts';
import { clip, kmlToGeoJSON } from './geo.ts';
import { BRISBANE_BBOX, type BBox, type FC, type Upstream } from './types.ts';

export const STATIC_CAP = 20000;
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const OVERPASS_UA = 'BrisbanePalantir/1.0 (open-data harvester)'; // overpass-api.de rejects browser-like UAs (406)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function overpass(q: string[], lines = false, bbox: BBox = BRISBANE_BBOX): Promise<FC & { osmBase?: string }> {
  const [w, s, e, n] = bbox;
  const body = q.map((x) => `${x}(${s},${w},${n},${e});`).join('');
  const query = `[out:json][timeout:180];(${body});out ${lines ? 'geom' : 'center'} tags;`;
  let last: unknown;
  for (const url of OVERPASS)
    for (let i = 0; i < 2; i++) {
      try {
        const res = await fetch(url, { method: 'POST', body: new URLSearchParams({ data: query }), headers: { 'user-agent': OVERPASS_UA }, signal: AbortSignal.timeout(200000) });
        if (!res.ok) throw new Error(`overpass HTTP ${res.status}`);
        const json: any = await res.json();
        const features = (json.elements ?? [])
          .map((el: any) => {
            const geometry =
              lines && el.geometry
                ? { type: 'LineString', coordinates: el.geometry.map((p: any) => [p.lon, p.lat]) }
                : el.type === 'node'
                  ? { type: 'Point', coordinates: [el.lon, el.lat] }
                  : el.center
                    ? { type: 'Point', coordinates: [el.center.lon, el.center.lat] }
                    : null;
            return geometry && { type: 'Feature', id: `${el.type}/${el.id}`, geometry, properties: { osm_id: `${el.type}/${el.id}`, ...el.tags } };
          })
          .filter(Boolean);
        return { type: 'FeatureCollection', features, osmBase: json.osm3s?.timestamp_osm_base };
      } catch (err) {
        last = err;
        await sleep(8000 * (i + 1));
      }
    }
  throw last;
}

export async function fileGeo(url: string, format: 'kml' | 'geojson', bbox: BBox = BRISBANE_BBOX): Promise<FC> {
  const txt = await (await fetchWithTimeout(url, { timeoutMs: 120000 })).text();
  if (txt.length > 60e6) throw new Error('file too large');
  return clip(format === 'kml' ? kmlToGeoJSON(txt) : JSON.parse(txt), bbox);
}

// Whole-Brisbane fetch for static-geo layers.
export async function fetchStatic(up: Upstream): Promise<FC> {
  switch (up.type) {
    case 'arcgis':
      return arcgisQuery(up, BRISBANE_BBOX, { cap: STATIC_CAP, offsetDeg: up.offsetDeg ?? 0.00002, timeoutMs: 180000 });
    case 'ckan-sql':
      return ckanPoints(up.base, up.resourceId, up.lat, up.lon, BRISBANE_BBOX, STATIC_CAP);
    case 'file-url':
      return fileGeo(up.url, up.format);
    case 'osm': {
      const { osmBase, ...fc } = await overpass(up.q, up.lines);
      return fc;
    }
    default:
      throw new Error(`no static fetcher for ${up.type}`);
  }
}

// Per-viewport fetch for remote-geo layers.
export async function fetchBBox(up: Upstream, bbox: BBox, cap: number): Promise<FC> {
  if (up.type === 'arcgis') return arcgisQuery(up, bbox, { cap, offsetDeg: (bbox[2] - bbox[0]) / 2500 });
  if (up.type === 'ckan-sql') return ckanPoints(up.base, up.resourceId, up.lat, up.lon, bbox, cap);
  throw new Error(`no bbox fetcher for ${up.type}`);
}
