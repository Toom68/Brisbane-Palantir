import type { EntityRef, EntityType, IntelEvent, Severity } from '../types.ts';

export const entityKey = (e: Pick<EntityRef, 'type' | 'id'>) => `${e.type}:${e.id}`;

export const TYPE_LABEL: Record<EntityType, string> = {
  vehicle: 'Vehicle',
  route: 'Route',
  stop: 'Stop',
  suburb: 'Suburb',
  incident: 'Incident',
  camera: 'Camera',
  aircraft: 'Aircraft',
  outage: 'Outage',
  fire: 'Fire',
  'weather-station': 'Weather stn',
  warning: 'Warning',
  'crime-area': 'Crime area',
  place: 'Place',
  feature: 'Feature',
};

export const TYPE_ORDER: EntityType[] = [
  'vehicle', 'route', 'stop', 'suburb', 'place', 'incident', 'camera', 'aircraft', 'outage', 'fire', 'warning', 'weather-station', 'crime-area', 'feature',
];

/** Node / chip colour per entity type. */
export const TYPE_COLOR: Record<EntityType, string> = {
  vehicle: '#3d8bfd',
  route: '#60a5fa',
  stop: '#94a3b8',
  suburb: '#a78bfa',
  incident: '#f97316',
  camera: '#2dd4bf',
  aircraft: '#38bdf8',
  outage: '#facc15',
  fire: '#ef4444',
  'weather-station': '#f59e0b',
  warning: '#f43f5e',
  'crime-area': '#e879f9',
  place: '#cbd5e1',
  feature: '#64748b',
};

export const SEVERITIES: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
export const SEV_COLOR: Record<Severity, string> = {
  critical: '#ef4444',
  high: '#f97316',
  medium: '#f59e0b',
  low: '#22d3ee',
  info: '#64748b',
};
export const SEV_RANK: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 };

export const CATEGORIES: IntelEvent['category'][] = ['traffic', 'transit', 'aviation', 'utilities', 'hazard', 'weather', 'environment', 'health', 'crime', 'system'];
export const CATEGORY_ICON: Record<IntelEvent['category'], EntityType | 'system'> = {
  traffic: 'incident',
  transit: 'vehicle',
  aviation: 'aircraft',
  utilities: 'outage',
  hazard: 'fire',
  weather: 'weather-station',
  environment: 'place',
  health: 'warning',
  crime: 'crime-area',
  system: 'system',
};

/** Map a catalog layer id to the fusion entity type its features represent. */
export function entityTypeForLayer(layerId: string): EntityType {
  if (layerId.startsWith('transit:vehicles')) return 'vehicle';
  if (layerId === 'transit:stops') return 'stop';
  if (layerId.startsWith('transit:network')) return 'route';
  if (layerId === 'live:traffic-cameras') return 'camera';
  if (/^live:traffic-/.test(layerId)) return 'incident';
  if (layerId === 'live:aircraft') return 'aircraft';
  if (/^live:power-outages/.test(layerId)) return 'outage';
  if (/^live:(bushfires|fire-hotspots)/.test(layerId)) return 'fire';
  if (layerId === 'live:weather-observations') return 'weather-station';
  if (layerId === 'live:weather-warnings') return 'warning';
  if (/crime/i.test(layerId)) return 'crime-area';
  return 'feature';
}

const ID_KEYS = ['id', 'objectid', 'OBJECTID', 'fid', 'FID', 'gid', 'ogc_fid', 'event_id', 'stopId', 'icao24', 'uid', 'asset_id'];

/** Stable-ish key for a feature: original feature id, else a common id property, else index. */
export function featureKey(feature: { id?: unknown; properties?: Record<string, unknown> | null }, fallbackIndex?: number): string {
  if (feature.id != null && feature.id !== '') return String(feature.id);
  const p = feature.properties ?? {};
  for (const k of ID_KEYS) if (p[k] != null && p[k] !== '') return String(p[k]);
  return fallbackIndex != null ? `#${fallbackIndex}` : `#${Math.abs(hash(JSON.stringify(p)))}`;
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

export function maxSeverity(list: { severity?: Severity }[]): Severity | undefined {
  let best: Severity | undefined;
  for (const x of list) if (x.severity && (!best || SEV_RANK[x.severity] > SEV_RANK[best])) best = x.severity;
  return best;
}

export function hasCoords(e: { lon?: number; lat?: number } | null | undefined): e is { lon: number; lat: number } {
  return !!e && Number.isFinite(e.lon) && Number.isFinite(e.lat);
}
