import type { GeometryKind, LayerEntry } from '../../../../shared/types.ts';

export type BBox = [number, number, number, number]; // w,s,e,n (EPSG:4326)
export const BRISBANE_BBOX: BBox = [152.65, -27.8, 153.55, -27.0];

// Recipe for fetching a layer's data from its upstream API. Stored in the server-side catalog, never sent to clients.
// static-geo layers are fetched for the whole Brisbane bbox and kept in the qld-geo DiskCache; remote-geo per viewport.
export type Upstream =
  | { type: 'arcgis'; url: string; geom: GeometryKind; pageSize: number; pagination: boolean; offsetDeg?: number }
  | { type: 'ckan-sql'; base: string; resourceId: string; lat: string; lon: string }
  | { type: 'ckan-ds'; base: string; resourceId: string }
  | { type: 'file-url'; url: string; format: 'kml' | 'geojson' } // small KML/GeoJSON download, clipped to Brisbane
  | { type: 'osm'; q: string[]; lines?: boolean } // Overpass query parts (bbox appended)
  | { type: 'file'; file: string }; // legacy (v1 catalogs): data/qld/geo file, superseded by the DiskCache

export type Stage = 'osm' | 'abs' | 'daa' | 'dataqld' | 'datagovau' | 'qspatial';

export interface QldLayer extends LayerEntry {
  _geo?: Upstream; // static-geo / remote-geo data source
  _rec?: Upstream; // recordsUrl source
  _stage?: Stage;
}

export interface QldCatalog {
  version?: number; // 2 = recipes (API-first); absent = legacy harvested catalog
  generated: string;
  complete?: boolean; // false while a first (empty-cache) build is still running
  layers: QldLayer[];
}

export interface FC {
  type: 'FeatureCollection';
  features: any[];
  truncated?: boolean;
}
