import type { Feature, FeatureCollection, LineString, Point } from 'geojson';
import type { LayerEntry, TransitMode, VehicleProps } from '../../shared/types.ts';

export type { LayerEntry, TransitMode, VehicleProps };

/** LayerEntry may carry a raster tile template (e.g. rain radar). */
export interface RasterSpec {
  tiles: string[];
  tileSize?: number;
  attribution?: string;
  minzoom?: number;
  maxzoom?: number;
  opacity?: number;
}
export type CatalogEntry = LayerEntry & { raster?: RasterSpec };

export type VehicleCollection = FeatureCollection<Point, VehicleProps> & { timestamp?: number };

export interface UpcomingStop {
  stopId: string;
  stopName?: string;
  lon?: number;
  lat?: number;
  stopSequence?: number;
  arrivalTime?: number | string | null;
  departureTime?: number | string | null;
  delaySeconds?: number | null;
}

export interface VehicleDetail {
  vehicle: Feature<Point, VehicleProps> | VehicleProps | null;
  trip?: Record<string, unknown> | null;
  upcoming?: UpcomingStop[];
  shape?: Feature<LineString> | null;
}

export interface RouteInfo {
  routeId: string;
  shortName?: string;
  longName?: string;
  mode: TransitMode;
  color?: string;
  textColor?: string;
  vehicleCount?: number;
}

export interface StopProps {
  stopId: string;
  name?: string;
  code?: string;
}

export interface Departure {
  tripId?: string;
  routeId?: string;
  routeShortName?: string;
  routeColor?: string;
  mode?: TransitMode;
  headsign?: string;
  time?: number | string;
  delaySeconds?: number | null;
  realtime?: boolean;
  vehicleId?: string;
}

export interface DeparturesResponse {
  stop?: Partial<StopProps> & { lon?: number; lat?: number };
  departures: Departure[];
}

export interface TransitAlert {
  id: string;
  header?: string;
  description?: string;
  url?: string;
  cause?: string;
  effect?: string;
  activePeriods?: Array<{ start?: number | string; end?: number | string }>;
  routeIds?: string[];
  stopIds?: string[];
}

export interface TransitStats {
  feedTimestamp?: number;
  vehicles?: Partial<Record<'total' | 'bus' | 'rail' | 'ferry' | 'tram', number>>;
  onTimePct?: number;
  avgDelaySeconds?: number;
  alerts?: number;
}

export interface FeedStatus {
  id: string;
  title?: string;
  count?: number;
  updated?: string | number;
  ok?: boolean;
  error?: string;
}

import type { Dossier as BaseDossier, IntelEvent as BaseEvent } from '../../shared/types.ts';
export type { AreaReport, EntityLink, EntityRef, EntityType, Severity, SitRep } from '../../shared/types.ts';

/** Fusion additions (optional fields beyond shared/types.ts). */
export type IntelEvent = BaseEvent & { active?: boolean; ended?: number };
export type Dossier = BaseDossier & { geometry?: import('geojson').Geometry | null };
