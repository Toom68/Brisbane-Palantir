// Deterministic, pleasant per-layer colors tuned for a dark basemap.
const PALETTE = [
  '#22d3ee', '#f59e0b', '#a78bfa', '#34d399', '#f472b6', '#60a5fa', '#fb923c', '#facc15',
  '#4ade80', '#e879f9', '#38bdf8', '#f87171', '#2dd4bf', '#c084fc', '#fbbf24', '#818cf8',
];

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function layerColor(id: string, suggested?: string): string {
  if (suggested && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(suggested)) return suggested;
  const h = hashString(id);
  if (h % 3 === 0) return PALETTE[h % PALETTE.length];
  // HSL spread for more variety
  const hue = h % 360;
  return hslToHex(hue, 72, 60);
}

function hslToHex(h: number, s: number, l: number): string {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const to = (x: number) =>
    Math.round(x * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${to(f(0))}${to(f(8))}${to(f(4))}`;
}

export function normalizeHex(c: string | undefined, fallback = '#22d3ee'): string {
  if (!c) return fallback;
  let s = c.trim();
  if (!s.startsWith('#')) s = '#' + s;
  if (/^#[0-9a-f]{3}$/i.test(s)) s = '#' + s.slice(1).split('').map((x) => x + x).join('');
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : fallback;
}

/** Relative luminance-based contrast text colour. */
export function contrastText(hex: string): string {
  const h = normalizeHex(hex);
  const r = parseInt(h.slice(1, 3), 16);
  const g = parseInt(h.slice(3, 5), 16);
  const b = parseInt(h.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#05080c' : '#ffffff';
}
