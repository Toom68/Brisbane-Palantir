// Shared contracts between server providers and the web client.
// Every layer the app can show is described by a LayerEntry returned from GET /api/catalog.

export type LayerKind =
  | 'static-geo' // whole GeoJSON fetched once from dataUrl
  | 'remote-geo' // too big to fetch whole: client MUST pass ?bbox=w,s,e,n (and respect minZoom)
  | 'live' // GeoJSON fetched from dataUrl and re-polled every refreshSeconds
  | 'table'; // non-spatial dataset; rows from recordsUrl

export type GeometryKind = 'point' | 'line' | 'polygon' | 'mixed' | 'none';

export interface FieldInfo {
  name: string;
  label?: string;
  type?: string;
}

export interface LayerEntry {
  id: string; // globally unique, namespaced: "bcc:<dataset_id>", "transit:vehicles", "live:qldtraffic-events", "qld:<id>"
  source: string; // human-readable publisher, e.g. "Brisbane City Council", "TransLink", "QLDTraffic"
  provider: string; // provider name: 'bcc' | 'transit' | 'feeds' | 'qld'
  title: string;
  description?: string; // plain text (no HTML), <= ~400 chars
  theme: string; // category used to group layers in the UI, e.g. "Transport", "Environment", "Property and Planning", "Hazards"
  kind: LayerKind;
  geometry: GeometryKind;
  featureCount?: number;
  dataUrl?: string; // GeoJSON endpoint (all kinds except 'table')
  recordsUrl?: string; // tabular rows endpoint: returns RecordsResponse; supports ?limit=&offset=&q=
  minZoom?: number; // for remote-geo
  refreshSeconds?: number; // for live
  color?: string; // optional suggested hex color
  fields?: FieldInfo[];
  sourceUrl?: string; // link to original dataset page
  updated?: string; // ISO timestamp of last data update
  tags?: string[];
}

export interface RecordsResponse {
  total: number;
  fields: FieldInfo[];
  rows: Record<string, unknown>[];
}

// ---- Transit (TransLink GTFS / GTFS-RT) ----
export type TransitMode = 'bus' | 'rail' | 'ferry' | 'tram' | 'other';

// Properties of each Feature in GET /api/transit/vehicles (GeoJSON FeatureCollection of Points)
export interface VehicleProps {
  id: string; // vehicle id
  label?: string;
  tripId?: string;
  routeId?: string;
  routeShortName?: string;
  routeLongName?: string;
  routeColor?: string; // hex with '#'
  mode: TransitMode;
  headsign?: string;
  directionId?: number;
  bearing?: number;
  speed?: number; // m/s
  delaySeconds?: number; // from TripUpdates (positive = late)
  occupancy?: string;
  stopId?: string; // current/next stop
  timestamp: number; // unix seconds of position
}
