import type { GeometryKind, LayerEntry } from '../../../../shared/types.ts';

export type BBox = [number, number, number, number]; // w,s,e,n (EPSG:4326)
export const BRISBANE_BBOX: BBox = [152.65, -27.8, 153.55, -27.0];

// Where the data for a layer actually lives. Stored in data/qld/catalog.json, never sent to clients.
export type Upstream =
  | { type: 'file'; file: string } // gzipped GeoJSON relative to data/qld
  | { type: 'arcgis'; url: string; geom: GeometryKind; pageSize: number; pagination: boolean }
  | { type: 'ckan-sql'; base: string; resourceId: string; lat: string; lon: string }
  | { type: 'ckan-ds'; base: string; resourceId: string };

export interface QldLayer extends LayerEntry {
  _geo?: Upstream; // for static-geo / remote-geo
  _rec?: Upstream; // for recordsUrl
}

export interface QldCatalog {
  generated: string;
  layers: QldLayer[];
}

export interface FC {
  type: 'FeatureCollection';
  features: any[];
  truncated?: boolean;
}
