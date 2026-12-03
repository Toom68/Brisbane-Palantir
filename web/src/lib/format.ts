export const nf = new Intl.NumberFormat('en-AU');
export const fmtNum = (n: number | undefined | null) => (n == null || !Number.isFinite(n) ? '—' : nf.format(n));

export function fmtCompact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1_000_000) return Math.round(n / 1000) + 'k';
  return (n / 1_000_000).toFixed(1) + 'M';
}

export function fmtCoord(lng: number, lat: number, dp = 5): string {
  return `${lat.toFixed(dp)}, ${lng.toFixed(dp)}`;
}

const TITLE_KEYS = ['title', 'name', 'label', 'display_name', 'headline', 'description_short', 'park_name', 'site_name', 'facility_name', 'suburb', 'street_name', 'address', 'description', 'type'];

/** Best-effort human title for an arbitrary feature's properties. */
export function featureTitle(props: Record<string, unknown> | null | undefined, fallback = 'Feature'): string {
  if (!props) return fallback;
  const keys = Object.keys(props);
  const lower = new Map(keys.map((k) => [k.toLowerCase(), k]));
  for (const tk of TITLE_KEYS) {
    const k = lower.get(tk);
    if (k) {
      const v = props[k];
      if ((typeof v === 'string' && v.trim()) || typeof v === 'number') return String(v).slice(0, 120);
    }
  }
  for (const k of keys) {
    const kl = k.toLowerCase();
    if (kl.endsWith('name') || kl.endsWith('_title') || kl.endsWith('_desc')) {
      const v = props[k];
      if (typeof v === 'string' && v.trim()) return v.slice(0, 120);
    }
  }
  for (const k of keys) {
    const v = props[k];
    if (typeof v === 'string' && v.length > 1 && v.length < 80 && !/^https?:/.test(v)) return v;
  }
  return fallback;
}

export function humanizeKey(k: string): string {
  return k
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isUrl(v: unknown): boolean {
  return typeof v === 'string' && /^https?:\/\/\S+$/i.test(v.trim());
}

export function isImageUrl(k: string, v: unknown): boolean {
  if (!isUrl(v)) return false;
  const u = v as string;
  return /^(image|img|photo|picture|thumbnail|snapshot|camera_image|imageurl|image_url)$/i.test(k) || /\.(jpe?g|png|gif|webp)(\?|$)/i.test(u);
}

export function csvEscape(v: unknown): string {
  if (v == null) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function downloadText(filename: string, text: string, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
