// Weather: BoM station observations (Open-Meteo fallback), BoM QLD warnings (RSS), RainViewer radar tiles.
import { fetchJson } from '../../lib/http.ts';
import { BROWSER_UA, Source, fetchText, mapLimit, num, point, xmlText, type Feature, type Feed } from './util.ts';

// SE Qld BoM observation stations (product IDQ60901). BoM JSON only gives 0.1° coords, so we keep better ones here.
const STATIONS: [wmo: number, name: string, lat: number, lon: number][] = [
  [94576, 'Brisbane', -27.4808, 153.0389],
  [94578, 'Brisbane Airport', -27.3917, 153.1292],
  [94575, 'Archerfield', -27.5717, 153.0078],
  [94568, 'Amberley', -27.6297, 152.7111],
  [94561, 'Redland (Alexandra Hills)', -27.5385, 153.2227],
  [94419, 'Greenbank (Defence)', -27.7039, 152.9706],
  [94418, 'Canungra (Defence)', -28.0175, 153.1683],
  [94591, 'Banana Bank', -27.4683, 153.3022],
  [99497, 'Hope Banks Beacon', -27.3833, 153.3333],
  [94590, 'Inner Beacon', -27.3125, 153.2003],
  [99496, 'North West 10 Beacon', -27.0333, 153.2167],
  [94593, 'Point Lookout', -27.4361, 153.5464],
  [94594, 'Cape Moreton', -27.0314, 153.4661],
  [95566, 'Beerburrum', -26.9583, 152.9603],
  [94580, 'Gold Coast Seaway', -27.9390, 153.4283],
  [94592, 'Coolangatta', -28.1681, 153.5053],
  [95575, 'Beaudesert', -27.9670, 152.9930],
  [94562, 'Gatton', -27.5436, 152.3375],
  [95551, 'Toowoomba', -27.5425, 151.9134],
  [99435, 'Wellcamp Airport', -27.5583, 151.7933],
  [94552, 'Oakey', -27.4034, 151.7413],
  [94555, 'Warwick', -28.2061, 152.1003],
  [94569, 'Sunshine Coast Airport', -26.6033, 153.0911],
  [95572, 'Nambour', -26.6431, 152.9392],
  [94570, 'Tewantin', -26.3911, 153.0403],
  [94566, 'Gympie', -26.1831, 152.6414],
  [94549, 'Kingaroy', -26.5737, 151.8398],
  [94584, 'Double Island Point', -25.9319, 153.1906],
  [94420, 'Tin Can Bay (Defence)', -25.9194, 152.9806],
];

const bomTime = (s?: string) => (s && /^\d{14}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:00Z` : null);
const tempTitle = (name: string, t: number | null, wind?: string | null) =>
  `${name}${t == null ? '' : ` ${t.toFixed(1)}°C`}${wind ? `, ${wind}` : ''}`;

let obsProvider = 'BoM';

async function bomStation([wmo, name, lat, lon]: (typeof STATIONS)[number]): Promise<Feature> {
  const j = await fetchJson<any>(`https://www.bom.gov.au/fwo/IDQ60901/IDQ60901.${wmo}.json`, {
    headers: { 'user-agent': BROWSER_UA, accept: 'application/json' },
    timeoutMs: 15000,
  });
  const o = j?.observations?.data?.[0];
  if (!o) throw new Error(`no obs for ${wmo}`);
  const wind = o.wind_dir && o.wind_dir !== '-' ? `${o.wind_dir} ${o.wind_spd_kmh ?? '?'} km/h` : null;
  return {
    type: 'Feature',
    id: wmo,
    geometry: point(lon, lat),
    properties: {
      title: tempTitle(name, num(o.air_temp), wind),
      station: name,
      wmo,
      observed: bomTime(o.aifstime_utc),
      local_time: o.local_date_time,
      air_temp_c: num(o.air_temp),
      apparent_temp_c: num(o.apparent_t),
      dew_point_c: num(o.dewpt),
      humidity_pct: num(o.rel_hum),
      wind_dir: o.wind_dir === '-' ? null : o.wind_dir,
      wind_kmh: num(o.wind_spd_kmh),
      gust_kmh: num(o.gust_kmh),
      pressure_hpa: num(o.press_msl ?? o.press),
      rain_since_9am_mm: num(o.rain_trace),
      cloud: o.cloud === '-' ? null : o.cloud,
      visibility_km: num(o.vis_km),
      weather: o.weather === '-' ? null : o.weather,
      link: `https://www.bom.gov.au/products/IDQ60901/IDQ60901.${wmo}.shtml`,
      source: 'Bureau of Meteorology',
    },
  };
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
async function openMeteo(stations: typeof STATIONS): Promise<Feature[]> {
  const q = new URLSearchParams({
    latitude: stations.map((s) => s[2]).join(','),
    longitude: stations.map((s) => s[3]).join(','),
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m,pressure_msl,precipitation,weather_code',
    timezone: 'UTC',
  });
  const r = await fetchJson<any>(`https://api.open-meteo.com/v1/forecast?${q}`);
  const arr = Array.isArray(r) ? r : [r];
  return arr.map((x, i): Feature => {
    const [wmo, name, lat, lon] = stations[i];
    const c = x.current ?? {};
    const dir = c.wind_direction_10m == null ? null : COMPASS[Math.round(c.wind_direction_10m / 22.5) % 16];
    return {
      type: 'Feature',
      id: wmo,
      geometry: point(lon, lat),
      properties: {
        title: tempTitle(name, c.temperature_2m ?? null, dir ? `${dir} ${Math.round(c.wind_speed_10m)} km/h` : null),
        station: name,
        wmo,
        observed: c.time ? `${c.time}:00Z` : null,
        air_temp_c: c.temperature_2m,
        apparent_temp_c: c.apparent_temperature,
        humidity_pct: c.relative_humidity_2m,
        wind_dir: dir,
        wind_kmh: c.wind_speed_10m,
        gust_kmh: c.wind_gusts_10m,
        pressure_hpa: c.pressure_msl,
        precipitation_mm: c.precipitation,
        weather_code: c.weather_code,
        source: 'Open-Meteo (model, BoM unavailable)',
      },
    };
  });
}

const observations = new Source<Feature[]>(600, async () => {
  const bom = await mapLimit(STATIONS, 6, bomStation);
  const missing = STATIONS.filter((_, i) => !bom[i]);
  let fallback: Feature[] = [];
  if (missing.length) fallback = await openMeteo(missing).catch(() => []);
  const all = [...(bom.filter(Boolean) as Feature[]), ...fallback];
  if (!all.length) throw new Error('BoM and Open-Meteo both unavailable');
  obsProvider = missing.length === 0 ? 'BoM' : missing.length === STATIONS.length ? 'Open-Meteo' : 'BoM + Open-Meteo';
  return all;
});

const warnings = new Source<Feature[]>(600, async () => {
  const xml = await fetchText('https://www.bom.gov.au/fwo/IDZ00056.warnings_qld.xml', { headers: { 'user-agent': BROWSER_UA } });
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m, i): Feature => {
    const raw = xmlText(m[1], 'title') ?? '';
    const title = raw.replace(/^\d{2}\/\d{2}:\d{2}\s+\w+\s+/, '');
    const pub = xmlText(m[1], 'pubDate');
    const link = (xmlText(m[1], 'link') ?? '').replace(/^http:\/\/reg\./, 'https://www.');
    const type = /flood/i.test(title) ? 'Flood' : /thunderstorm/i.test(title) ? 'Severe thunderstorm' : /cyclone/i.test(title) ? 'Tropical cyclone' : /fire/i.test(title) ? 'Fire weather' : /heatwave/i.test(title) ? 'Heatwave' : /wind|marine|gale/i.test(title) ? 'Wind / marine' : 'Other';
    return {
      type: 'Feature',
      id: i,
      geometry: null,
      properties: { title, warning_type: type, issued: pub ? new Date(pub).toISOString() : null, link, south_east: /south ?east|brisbane|moreton|gold coast|sunshine coast|logan|ipswich|lockyer|bremer|albert|pine|caboolture|stanley|redland/i.test(title) },
    };
  });
});

// ---- RainViewer radar (raster tiles; free tier: max zoom 7, colour scheme 2) ----
export interface RadarFrame { time: number; iso: string; tileUrl: string }
const RAINVIEWER_OPTS = '256/{z}/{x}/{y}/2/1_1.png';
const radar = new Source<{ frames: RadarFrame[]; host: string }>(300, async () => {
  const j = await fetchJson<any>('https://api.rainviewer.com/public/weather-maps.json');
  const host: string = j.host ?? 'https://tilecache.rainviewer.com';
  const frames = [...(j.radar?.past ?? []), ...(j.radar?.nowcast ?? [])].map((f: any) => ({
    time: f.time,
    iso: new Date(f.time * 1000).toISOString(),
    tileUrl: `${host}${f.path}/${RAINVIEWER_OPTS}`,
  }));
  if (!frames.length) throw new Error('RainViewer: no frames');
  return { frames, host };
});
export const radarRaster = (frames: RadarFrame[] | undefined) => {
  const latest = frames?.at(-1);
  return {
    tiles: latest ? [latest.tileUrl] : [],
    tileSize: 256,
    minzoom: 0,
    maxzoom: 7,
    attribution: 'Radar © RainViewer',
    opacity: 0.6,
  };
};
let radarCache: { frames: RadarFrame[] } | undefined;
export const getRadar = async () => {
  try {
    radarCache = await radar.get();
  } catch {
    /* serve last */
  }
  const frames = radarCache?.frames ?? [];
  const latest = frames.at(-1);
  return { tileUrl: latest?.tileUrl ?? null, timestamp: latest?.iso ?? null, frames, raster: radarRaster(frames) };
};

export const weatherFeeds: Feed[] = [
  {
    slug: 'weather-observations',
    source: observations,
    features: () => observations.get(),
    extra: () => ({ provider: obsProvider }),
    meta: {
      title: 'Weather observations (BoM)',
      source: 'Bureau of Meteorology',
      theme: 'Weather',
      geometry: 'point',
      refreshSeconds: 600,
      color: '#f59e0b',
      description:
        'Latest observations from ~29 Bureau of Meteorology stations across South East Queensland: temperature, feels-like, humidity, wind, gusts, pressure, rain since 9am. Falls back to Open-Meteo model values if BoM is unreachable.',
      sourceUrl: 'https://www.bom.gov.au/qld/observations/brisbane.shtml',
      tags: ['weather', 'bom', 'live'],
    },
  },
  {
    slug: 'weather-warnings',
    source: warnings,
    features: () => warnings.get(),
    meta: {
      title: 'BoM weather warnings (QLD)',
      source: 'Bureau of Meteorology',
      theme: 'Weather',
      geometry: 'none',
      refreshSeconds: 600,
      color: '#ef4444',
      description:
        'Current Bureau of Meteorology warnings for Queensland (flood, severe thunderstorm, wind, cyclone, fire weather, heatwave). No geometry: list/ticker only. `south_east` flags warnings that mention SEQ areas.',
      sourceUrl: 'https://www.bom.gov.au/qld/warnings/',
      tags: ['weather', 'warnings', 'live'],
    },
  },
  {
    slug: 'radar',
    source: radar as Source<unknown>,
    features: async () => {
      await getRadar();
      return [];
    },
    extra: () => {
      const frames = radarCache?.frames ?? [];
      return { tileUrl: frames.at(-1)?.tileUrl ?? null, timestamp: frames.at(-1)?.iso ?? null, frames, raster: radarRaster(frames) };
    },
    catalogExtra: () => {
      void getRadar(); // refresh in background if stale (cheap when cached)
      return { raster: radarRaster(radarCache?.frames) };
    },
    meta: {
      title: 'Rain radar',
      source: 'RainViewer',
      theme: 'Weather',
      geometry: 'none',
      refreshSeconds: 300,
      color: '#60a5fa',
      description:
        'Composite rain radar as XYZ raster tiles (RainViewer, free tier: max zoom 7 - overzoom beyond). Use the `raster` field (tiles/tileSize/maxzoom) for a raster source; GET /api/feeds/radar gives the latest frame plus ~2h of past frames for animation.',
      sourceUrl: 'https://www.rainviewer.com/api.html',
      tags: ['weather', 'radar', 'raster', 'live'],
    },
  },
];
