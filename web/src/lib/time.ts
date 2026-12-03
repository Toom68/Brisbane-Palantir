export const TZ = 'Australia/Brisbane';

const hmFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });
const hmsFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: TZ,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const dateFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
const dtFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: TZ,
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** Accepts unix seconds, unix ms, ISO strings, or "HH:MM(:SS)" (Brisbane local, today). Returns epoch ms or null. */
export function toMs(t: unknown): number | null {
  if (t == null || t === '') return null;
  if (typeof t === 'number' && Number.isFinite(t)) return t < 1e12 ? t * 1000 : t;
  if (typeof t === 'string') {
    if (/^\d+(\.\d+)?$/.test(t)) return toMs(Number(t));
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
    if (m) {
      // Brisbane is UTC+10 all year (no DST).
      const now = new Date();
      const bris = new Date(now.getTime() + 10 * 3600_000);
      const base = Date.UTC(bris.getUTCFullYear(), bris.getUTCMonth(), bris.getUTCDate()) - 10 * 3600_000;
      return base + (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)) * 1000;
    }
    const p = Date.parse(t);
    return Number.isNaN(p) ? null : p;
  }
  return null;
}

export const fmtHM = (ms: number) => hmFmt.format(ms);
export const fmtHMS = (ms: number) => hmsFmt.format(ms);
export const fmtDate = (ms: number) => dateFmt.format(ms);
export const fmtDateTime = (ms: number) => dtFmt.format(ms);

export function fmtAgo(ms: number, now = Date.now()): string {
  const s = Math.round((now - ms) / 1000);
  if (s < -120) return 'in ' + fmtDuration(-s);
  if (s < 5) return 'now';
  return fmtDuration(s) + ' ago';
}

export function fmtDuration(sec: number): string {
  sec = Math.abs(Math.round(sec));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m${sec % 60 ? ` ${sec % 60}s` : ''}`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
  return `${Math.floor(sec / 86400)}d`;
}

export function fmtDelay(sec: number | undefined | null): string {
  if (sec == null || !Number.isFinite(sec)) return '—';
  if (Math.abs(sec) < 60) return 'on time';
  const m = Math.round(Math.abs(sec) / 60);
  return sec > 0 ? `+${m} min late` : `${m} min early`;
}

export type DelayClass = 'ontime' | 'late' | 'verylate' | 'early' | 'unknown';
export function delayClass(sec: number | undefined | null): DelayClass {
  if (sec == null || !Number.isFinite(sec)) return 'unknown';
  if (sec < -60) return 'early';
  if (sec <= 180) return 'ontime';
  if (sec <= 600) return 'late';
  return 'verylate';
}
