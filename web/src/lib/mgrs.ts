// Minimal WGS84 lat/lon -> UTM -> MGRS converter (forward only), 1 m precision.

const a = 6378137;
const f = 1 / 298.257223563;
const k0 = 0.9996;
const e2 = f * (2 - f);
const ep2 = e2 / (1 - e2);

export interface UTM {
  zone: number;
  band: string;
  easting: number;
  northing: number;
}

const BANDS = 'CDEFGHJKLMNPQRSTUVWX';

export function toUTM(lat: number, lon: number): UTM {
  let zone = Math.floor((lon + 180) / 6) + 1;
  // Norway / Svalbard exceptions
  if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
  if (lat >= 72 && lat < 84) {
    if (lon >= 0 && lon < 9) zone = 31;
    else if (lon >= 9 && lon < 21) zone = 33;
    else if (lon >= 21 && lon < 33) zone = 35;
    else if (lon >= 33 && lon < 42) zone = 37;
  }
  const lon0 = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);
  const phi = lat * (Math.PI / 180);
  const lam = lon * (Math.PI / 180);
  const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2;
  const C = ep2 * Math.cos(phi) ** 2;
  const A = Math.cos(phi) * (lam - lon0);
  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 * e2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const easting =
    k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120) + 500000;
  let northing =
    k0 *
    (M +
      N *
        Math.tan(phi) *
        ((A * A) / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720));
  if (lat < 0) northing += 10000000;
  const band = lat >= 84 ? 'X' : lat < -80 ? 'C' : BANDS[Math.floor((lat + 80) / 8)];
  return { zone, band, easting, northing };
}

const COL_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV';

/** e.g. "56J MS 02345 61234" */
export function toMGRS(lat: number, lon: number, digits = 5): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -80 || lat > 84) return '—';
  const u = toUTM(lat, lon);
  const set = (u.zone - 1) % 3;
  const col = COL_SETS[set][Math.floor(u.easting / 100000) - 1] ?? '?';
  let rowIdx = Math.floor(u.northing / 100000) % 20;
  if (u.zone % 2 === 0) rowIdx = (rowIdx + 5) % 20;
  const row = ROW_LETTERS[rowIdx];
  const div = 10 ** (5 - digits);
  const e = String(Math.floor((u.easting % 100000) / div)).padStart(digits, '0');
  const n = String(Math.floor((u.northing % 100000) / div)).padStart(digits, '0');
  return `${u.zone}${u.band} ${col}${row} ${e} ${n}`;
}
