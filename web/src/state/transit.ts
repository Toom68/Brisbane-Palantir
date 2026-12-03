import type { FeatureCollection, Point } from 'geojson';
import { createStore } from '../lib/store.ts';
import type { RouteInfo, StopProps, TransitAlert, TransitMode, TransitStats, VehicleDetail, VehicleProps } from '../types.ts';

export type ModeCounts = Record<TransitMode | 'total', number>;

export interface TransitState {
  vehiclesState: 'idle' | 'loading' | 'ready' | 'error';
  vehiclesError?: string;
  feedTimestamp?: number;
  lastPoll?: number;
  counts: ModeCounts;
  shown: number;
  routes: RouteInfo[] | null;
  routesError?: string;
  alerts: TransitAlert[] | null;
  alertsError?: string;
  stats: TransitStats | null;
  stops: FeatureCollection<Point, StopProps> | null;
  /** Live props of the selected vehicle (refreshed each poll). */
  selected: VehicleProps | null;
  selectedPos: [number, number] | null;
  detail: VehicleDetail | null;
  detailState: 'idle' | 'loading' | 'ready' | 'error';
  detailError?: string;
}

export const emptyCounts = (): ModeCounts => ({ total: 0, bus: 0, rail: 0, ferry: 0, tram: 0, other: 0 });

export const transit = createStore<TransitState>({
  vehiclesState: 'idle',
  counts: emptyCounts(),
  shown: 0,
  routes: null,
  alerts: null,
  stats: null,
  stops: null,
  selected: null,
  selectedPos: null,
  detail: null,
  detailState: 'idle',
});
