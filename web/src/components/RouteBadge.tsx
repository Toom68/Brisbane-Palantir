import { contrastText, normalizeHex } from '../lib/color.ts';
import { MODE_COLORS } from '../map/icons.ts';
import type { TransitMode } from '../types.ts';

export function RouteBadge({
  name,
  color,
  textColor,
  mode,
  size,
}: {
  name?: string;
  color?: string;
  textColor?: string;
  mode?: TransitMode;
  size?: 'sm' | 'lg';
}) {
  const bg = normalizeHex(color, MODE_COLORS[mode ?? 'bus'] ?? '#22d3ee');
  const fg = textColor ? normalizeHex(textColor, contrastText(bg)) : contrastText(bg);
  return (
    <span className={`route-badge ${size ?? ''}`} style={{ background: bg, color: fg }}>
      {name || '—'}
    </span>
  );
}

export const MODE_LABEL: Record<TransitMode, string> = { bus: 'Bus', rail: 'Rail', ferry: 'Ferry', tram: 'Tram', other: 'Other' };
