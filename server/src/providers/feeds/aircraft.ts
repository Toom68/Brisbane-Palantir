// ADS-B aircraft around Brisbane: adsb.lol (primary, no key) with OpenSky Network anonymous API as fallback.
import { fetchJson } from '../../lib/http.ts';
import { Source, point, round, validLonLat, type Feature, type Feed } from './util.ts';

const LAT = -27.47;
const LON = 153.02;
const RADIUS_NM = 80; // covers BNE, Archerfield, Amberley, Gold Coast, Sunshine Coast, Wellcamp
const OPENSKY_BOX = { lamin: -28.8, lomin: 151.5, lamax: -26.1, lomax: 154.5 };

let lastProvider = 'adsb.lol';

async function fromAdsbLol(): Promise<Feature[]> {
  const d = await fetchJson<{ ac?: any[] }>(`https://api.adsb.lol/v2/lat/${LAT}/lon/${LON}/dist/${RADIUS_NM}`, { timeoutMs: 12000 });
  if (!Array.isArray(d.ac)) throw new Error('adsb.lol: no aircraft array');
  return d.ac
    .filter((a) => validLonLat(a.lon, a.lat))
    .map((a): Feature => {
      const callsign = typeof a.flight === 'string' ? a.flight.trim() : '';
      const onGround = a.alt_baro === 'ground';
      const altitude = onGround ? 0 : typeof a.alt_baro === 'number' ? a.alt_baro : (a.alt_geom ?? null);
      return {
        type: 'Feature',
        id: a.hex,
        geometry: point(a.lon, a.lat),
        properties: {
          title: callsign || a.r || a.hex,
          callsign: callsign || null,
          icao24: a.hex,
          registration: a.r ?? null,
          type: a.t ?? null,
          description: a.desc ?? null,
          category: a.category ?? null,
          altitude_ft: altitude,
          speed_kt: round(a.gs ?? null, 0),
          heading: round(a.track ?? a.true_heading ?? a.mag_heading ?? null, 0),
          vertical_rate_fpm: a.baro_rate ?? a.geom_rate ?? null,
          squawk: a.squawk ?? null,
          emergency: a.emergency && a.emergency !== 'none' ? a.emergency : null,
          onGround,
          distance_nm: round(a.dst ?? null, 1),
          seen_seconds_ago: round(a.seen_pos ?? a.seen ?? null, 0),
          source: 'adsb.lol',
        },
      };
    });
}

export async function fromOpenSky(): Promise<Feature[]> {
  const q = new URLSearchParams(Object.entries(OPENSKY_BOX).map(([k, v]) => [k, String(v)]));
  const d = await fetchJson<{ time: number; states: any[][] | null }>(`https://opensky-network.org/api/states/all?${q}`, { timeoutMs: 15000 });
  return (d.states ?? [])
    .filter((s) => validLonLat(s[5], s[6]))
    .map((s): Feature => {
      const callsign = typeof s[1] === 'string' ? s[1].trim() : '';
      const alt = s[7] ?? s[13];
      return {
        type: 'Feature',
        id: s[0],
        geometry: point(s[5], s[6]),
        properties: {
          title: callsign || s[0],
          callsign: callsign || null,
          icao24: s[0],
          origin_country: s[2],
          altitude_ft: s[8] ? 0 : alt == null ? null : Math.round(alt * 3.28084),
          speed_kt: s[9] == null ? null : Math.round(s[9] * 1.94384),
          heading: round(s[10], 0),
          vertical_rate_fpm: s[11] == null ? null : Math.round(s[11] * 196.85),
          squawk: s[14] ?? null,
          onGround: !!s[8],
          seen_seconds_ago: d.time && s[4] ? d.time - s[4] : null,
          source: 'OpenSky Network',
        },
      };
    });
}

const aircraft = new Source<Feature[]>(15, async () => {
  try {
    const f = await fromAdsbLol();
    lastProvider = 'adsb.lol';
    return f;
  } catch (err) {
    const f = await fromOpenSky().catch((e2) => {
      throw new Error(`adsb.lol: ${(err as Error).message}; OpenSky: ${(e2 as Error).message}`);
    });
    lastProvider = 'OpenSky Network';
    return f;
  }
});

export const aircraftFeeds: Feed[] = [
  {
    slug: 'aircraft',
    source: aircraft,
    features: () => aircraft.get(),
    extra: () => ({ provider: lastProvider }),
    meta: {
      title: 'Aircraft (ADS-B)',
      source: 'adsb.lol / OpenSky Network',
      theme: 'Aviation',
      geometry: 'point',
      refreshSeconds: 15,
      color: '#38bdf8',
      description:
        'Live aircraft positions within ~80 nm of Brisbane from community ADS-B receivers (adsb.lol, fallback OpenSky). Properties: callsign, icao24, registration, type, altitude_ft, speed_kt, heading (deg, rotate icons), squawk, onGround.',
      sourceUrl: 'https://adsb.lol',
      tags: ['aviation', 'flights', 'adsb', 'live'],
    },
  },
];
