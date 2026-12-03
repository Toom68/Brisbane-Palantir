import type { EntityType } from '../types.ts';

/** 16×16 stroke icon paths (SVG path syntax so they also work with canvas Path2D). */
export const ENTITY_PATHS: Record<EntityType | 'system' | 'bus' | 'rail' | 'ferry' | 'tram' | 'event' | 'aoi' | 'marker', string> = {
  vehicle: 'M4 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8h-11V4A1.5 1.5 0 0 1 4 2.5ZM2.5 8h11M5 12v1.5M11 12v1.5M5 10h.01M11 10h.01',
  bus: 'M4 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8h-11V4A1.5 1.5 0 0 1 4 2.5ZM2.5 8h11M5 12v1.5M11 12v1.5M5 10h.01M11 10h.01',
  rail: 'M5 2h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2ZM3 7h10M6 12l-2 2.5M10 12l2 2.5M6 9.5h.01M10 9.5h.01',
  ferry: 'M2 10.5l1.5 3h9l1.5-3H2ZM4 10.5V7h8v3.5M6.5 7V4.5h3V7M1.5 14.5c1 .6 2 .6 3 0s2-.6 3 0 2 .6 3 0 2-.6 3 0',
  tram: 'M5 4h6a1.5 1.5 0 0 1 1.5 1.5V11h-9V5.5A1.5 1.5 0 0 1 5 4ZM8 4V1.5M5.5 1.5h5M3.5 8h9M5.5 11l-1.5 3M10.5 11l1.5 3',
  route: 'M3 13.5a1.5 1.5 0 1 0 0-.01M13 2.5a1.5 1.5 0 1 0 0 .01M3 12V8.5a2 2 0 0 1 2-2h6a2 2 0 0 0 2-2V4',
  stop: 'M8 1.5a4.5 4.5 0 0 1 4.5 4.5c0 3.5-4.5 8.5-4.5 8.5S3.5 9.5 3.5 6A4.5 4.5 0 0 1 8 1.5ZM6.5 4.5h3v3h-3z',
  suburb: 'M2 4l4-1.5 4 1.5 4-1.5v9.5l-4 1.5-4-1.5-4 1.5V4ZM6 2.5v9.5M10 4v9.5',
  incident: 'M8 2 1.5 13.5h13L8 2ZM8 6.5v3.5M8 12v.01',
  camera: 'M2 5h8.5v6H2zM10.5 7l3.5-2v6l-3.5-2M5 8a1.2 1.2 0 1 0 0 .01',
  aircraft: 'M8 1.5c.7 0 1 .8 1 1.5v3.5l5 3v1.5l-5-1.5v3l1.5 1.2V14L8 13.4 5.5 14v-.8L7 12V9l-5 1.5V9l5-3V3c0-.7.3-1.5 1-1.5Z',
  outage: 'M9 1.5 3.5 9H8l-1 5.5L12.5 7H8l1-5.5Z',
  fire: 'M8 1.5c.5 2.5 4 4 4 8a4 4 0 0 1-8 0c0-1.8 1-3 2-3.5 0 1.2.5 2 1.5 2.3C7 6 7 3.5 8 1.5Z',
  'weather-station': 'M4.5 11.5h7a2.8 2.8 0 0 0 .3-5.6A4 4 0 0 0 4.2 6.5a2.5 2.5 0 0 0 .3 5ZM6 13.5l-.5 1.2M9 13.5l-.5 1.2M12 13.5l-.5 1.2',
  warning: 'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13ZM8 4.5v4.5M8 11v.01',
  'crime-area': 'M8 1.5l5.5 2v4c0 3.5-2.5 6-5.5 7-3-1-5.5-3.5-5.5-7v-4L8 1.5ZM6 8l1.5 1.5L10.5 6.5',
  place: 'M8 1.5a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13ZM8 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM8 7.5v1',
  feature: 'M8 1.5l6 3.25v6.5L8 14.5l-6-3.25v-6.5L8 1.5ZM8 8l6-3.25M8 8 2 4.75M8 8v6.5',
  system: 'M2.5 3h11v8h-11zM6 14h4M8 11v3M5 6.5l1.5 1.5L5 9.5M8.5 9.5h2',
  event: 'M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M8 5.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z',
  aoi: 'M2.5 2.5h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M2.5 5.5v-3M5 5h6v6H5z',
  marker: 'M8 14.5S3.5 9.5 3.5 6a4.5 4.5 0 0 1 9 0c0 3.5-4.5 8.5-4.5 8.5ZM8 4.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z',
};

export type IconKey = keyof typeof ENTITY_PATHS;

export function EntityIcon({ type, size = 14, color, className }: { type: IconKey | string; size?: number; color?: string; className?: string }) {
  const d = ENTITY_PATHS[type as IconKey] ?? ENTITY_PATHS.feature;
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke={color ?? 'currentColor'}
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      style={{ flex: 'none' }}
    >
      <path d={d} />
    </svg>
  );
}

/** Square type glyph with tinted background, used in lists / headers. */
export function TypeGlyph({ type, color, size = 22 }: { type: IconKey | string; color?: string; size?: number }) {
  return (
    <span className="type-glyph" style={{ width: size, height: size, color: color ?? 'var(--accent)', borderColor: color ? `${color}55` : undefined, background: color ? `${color}14` : undefined }}>
      <EntityIcon type={type} size={Math.round(size * 0.62)} />
    </span>
  );
}
