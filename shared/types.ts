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

// ---- Fusion / ontology layer (provider 'fusion', routes /api/fusion/*) ----
// Turns layers + feeds into an entity-centric model: objects, links, events, dossiers.

export type EntityType =
  | 'vehicle' | 'route' | 'stop' | 'suburb' | 'incident' | 'camera' | 'aircraft' | 'outage'
  | 'fire' | 'weather-station' | 'warning' | 'crime-area' | 'place' | 'feature';

export interface EntityRef {
  type: EntityType;
  id: string; // stable within type, e.g. vehicle id, stop id, suburb name slug, "<layerId>|<featureId>" for 'feature'
  title: string;
  subtitle?: string;
  lon?: number;
  lat?: number;
  layerId?: string; // catalog layer this entity comes from (if any)
}

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export interface IntelEvent {
  id: string; // stable across polls (dedupe key)
  time: number; // unix seconds (event start / first seen)
  updated?: number;
  category: 'traffic' | 'transit' | 'aviation' | 'utilities' | 'hazard' | 'weather' | 'environment' | 'health' | 'crime' | 'system';
  severity: Severity;
  title: string;
  detail?: string;
  lon?: number;
  lat?: number;
  entity?: EntityRef;
  source: string;
}

export interface EntityLink {
  rel: string; // e.g. 'operates-on', 'next-stop', 'located-in', 'near', 'affects', 'serves'
  entity: EntityRef;
  distanceM?: number;
}

export interface Dossier {
  entity: EntityRef;
  properties: Record<string, unknown>; // flat, human-readable
  metrics?: { label: string; value: string | number; unit?: string; severity?: Severity }[];
  links: EntityLink[];
  events: IntelEvent[]; // related recent events, newest first
  sections?: { title: string; rows: { label: string; value: string | number }[] }[];
  updated: number;
}

// GET /api/fusion/place?lon=&lat=&radius=  (radius metres, default 400)
// GET /api/fusion/area  (POST body: { polygon: [lon,lat][] } or { bbox: [w,s,e,n] })
export interface AreaReport {
  geometry: { type: 'Polygon'; coordinates: number[][][] } | null;
  suburbs: EntityRef[];
  metrics: { label: string; value: string | number; unit?: string; severity?: Severity }[];
  counts: Record<string, number>; // category -> count of entities inside
  entities: (EntityRef & { distanceM?: number })[]; // capped, nearest/most important first
  events: IntelEvent[];
  sections?: Dossier['sections'];
  updated: number;
}

// GET /api/fusion/brief  — situation report
export interface SitRep {
  generated: number;
  headline: string; // one-line generated summary
  status: Severity; // overall city status
  metrics: { label: string; value: string | number; unit?: string; severity?: Severity; trend?: number[] }[];
  sections: { title: string; severity?: Severity; items: { text: string; entity?: EntityRef; severity?: Severity }[] }[];
  topEvents: IntelEvent[];
}
