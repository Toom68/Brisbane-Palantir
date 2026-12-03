// Environment: Qld air quality stations (DESI XML), Qld wave buoys (DESI CSV), Seqwater dam levels (HTML table).
import { SEQ, Source, fetchText, inBox, num, point, stripHtml, xmlAttrs, type Feature, type Feed, type Props } from './util.ts';

// ---- Air quality ----
const AQ_SHORT: Record<string, string> = {
  'Particle PM2.5': 'PM2.5',
  'Particle PM10': 'PM10',
  'Particles TSP': 'TSP',
  Ozone: 'O3',
  'Nitrogen dioxide': 'NO2',
  'Sulfur dioxide': 'SO2',
  'Carbon monoxide': 'CO',
  Visibility: 'Visibility',
};
const AQ_UNIT: Record<string, string> = { 'PM2.5': 'µg/m³', PM10: 'µg/m³', TSP: 'µg/m³', O3: 'ppm', NO2: 'ppm', SO2: 'ppm', CO: 'ppm', Visibility: 'Mm⁻¹' };

const airQuality = new Source<Feature[]>(1800, async () => {
  const xml = await fetchText('https://apps.des.qld.gov.au/air-quality/xml/feed.php?category=1&region=ALL');
  const out: Feature[] = [];
  for (const rm of xml.matchAll(/<region\s([^>]*)>([\s\S]*?)<\/region>/g)) {
    const region = xmlAttrs(rm[1]).name;
    for (const sm of rm[2].matchAll(/<station\s([^>]*)>([\s\S]*?)<\/station>/g)) {
      const a = xmlAttrs(sm[1]);
      const lon = num(a.longitude);
      const lat = num(a.latitude);
      if (lon == null || lat == null) continue;
      const props: Props = {};
      let worst = 0;
      let worstName = '';
      for (const mm of sm[2].matchAll(/<measurement\s([^>]*)>([^<]*)<\/measurement>/g)) {
        const m = xmlAttrs(mm[1]);
        const k = AQ_SHORT[m.name] ?? m.name;
        props[`${k} (${AQ_UNIT[k] ?? ''})`.replace(' ()', '')] = num(mm[2]);
        props[`${k} rating`] = m.rating_name;
        const r = Number(m.rating);
        if (r > worst) [worst, worstName] = [r, m.rating_name];
      }
      out.push({
        type: 'Feature',
        id: a.name,
        geometry: point(lon, lat),
        properties: {
          title: `${a.name}: ${worstName || 'n/a'}`,
          station: a.name,
          region,
          rating: worstName || null,
          rating_level: worst || null, // 1 very good .. 5 very poor / 6 hazardous
          measured: a.measurementdate ? `${a.measurementdate}T${String(a.measurementhour).padStart(2, '0')}:00:00+10:00` : null,
          ...props,
          link: a.information,
        },
      });
    }
  }
  return out;
});

// ---- Wave buoys ----
const waves = new Source<Feature[]>(1800, async () => {
  const csv = await fetchText('https://apps.des.qld.gov.au/data-sets/waves/wave-7dayopdata.csv', { timeoutMs: 30000 });
  const latest = new Map<string, string[]>();
  for (const line of csv.split(/\r?\n/).slice(2)) {
    const c = line.split(',').map((s) => s.trim());
    if (c.length < 12 || !c[0]) continue;
    const prev = latest.get(c[0]);
    if (!prev || Number(c[2]) > Number(prev[2])) latest.set(c[0], c);
  }
  const v = (s: string) => {
    const n = num(s);
    return n == null || n <= -99 ? null : n;
  };
  return [...latest.values()]
    .filter((c) => inBox(Number(c[5]), Number(c[4]), SEQ))
    .map((c): Feature => {
      const hs = v(c[6]);
      return {
        type: 'Feature',
        id: c[1],
        geometry: point(Number(c[5]), Number(c[4])),
        properties: {
          title: `${c[0]}${hs == null ? '' : `: ${hs.toFixed(1)} m waves`}`,
          site: c[0],
          observed: new Date(Number(c[2]) * 1000).toISOString(),
          significant_height_m: hs,
          max_height_m: v(c[7]),
          peak_period_s: v(c[8]),
          zero_crossing_period_s: v(c[9]),
          sea_temp_c: v(c[10]),
          direction_deg: v(c[11]),
          current_speed: v(c[12] ?? ''),
          current_direction_deg: v(c[13] ?? ''),
        },
      };
    });
});

// ---- Seqwater dam levels ----
// Approximate dam wall locations (Seqwater page has no coordinates).
const DAMS: Record<string, [number, number]> = {
  Atkinson: [152.438, -27.418],
  'Baroon Pocket': [152.877, -26.712],
  'Bill Gunn (Lake Dyer)': [152.297, -27.623],
  Borumba: [152.584, -26.508],
  'Cedar Pocket': [152.775, -26.168],
  Clarendon: [152.319, -27.452],
  Cooloolabin: [152.873, -26.546],
  Enoggera: [152.917, -27.444],
  'Ewen Maddock': [153.003, -26.778],
  'Gold Creek': [152.884, -27.462],
  Hinze: [153.285, -28.050],
  'Lake Macdonald (Six Mile Creek)': [152.930, -26.385],
  'Lake Manchester': [152.758, -27.485],
  'Leslie Harrison': [153.200, -27.537],
  'Little Nerang': [153.287, -28.137],
  Maroon: [152.646, -28.180],
  Moogerah: [152.556, -28.040],
  Nindooinbah: [153.061, -27.970],
  'North Pine (Lake Samsonvale)': [152.937, -27.267],
  Poona: [152.687, -26.193],
  'Sideling Creek (Lake Kurwongbah)': [152.996, -27.268],
  Somerset: [152.551, -27.120],
  Wappa: [152.920, -26.570],
  Wivenhoe: [152.608, -27.391],
  Wyaralong: [152.865, -27.913],
};

const dams = new Source<Feature[]>(3600, async () => {
  const html = await fetchText('https://www.seqwater.com.au/dam-levels', { timeoutMs: 30000 });
  const start = html.indexOf('<table');
  const table = html.slice(start, html.indexOf('</table>', start));
  const out: Feature[] = [];
  for (const row of table.match(/<tr[\s\S]*?<\/tr>/g) ?? []) {
    const cells = [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)];
    if (cells.length < 5) continue;
    const name = stripHtml(cells[0][2].match(/<a[^>]*>([\s\S]*?)<\/a>/)?.[1] ?? '');
    const pos = DAMS[name];
    if (!name || !pos) continue;
    const pct = num(stripHtml(cells[3][2]).replace('%', ''));
    const obsTs = Number(xmlAttrs(cells[4][1])['data-sort']);
    out.push({
      type: 'Feature',
      id: name,
      geometry: point(pos[0], pos[1]),
      properties: {
        title: `${name}: ${pct ?? '?'}%`,
        dam: name,
        percent_full: pct,
        full_supply_ml: num(stripHtml(cells[1][2]).replace(/ML/, '')),
        current_volume_ml: num(stripHtml(cells[2][2]).replace(/ML/, '')),
        observed: Number.isFinite(obsTs) && obsTs > 0 ? new Date(obsTs * 1000).toISOString() : stripHtml(cells[4][2]),
        comment: stripHtml(cells[5]?.[2] ?? '') || null,
        spilling: /spilling/i.test(cells[5]?.[2] ?? ''),
        location_note: 'approximate dam wall location',
      },
    });
  }
  if (!out.length) throw new Error('Seqwater: no dam rows parsed');
  return out;
});

export const environmentFeeds: Feed[] = [
  {
    slug: 'air-quality',
    source: airQuality,
    features: () => airQuality.get(),
    meta: {
      title: 'Air quality (live stations)',
      source: 'Queensland Government (DESI)',
      theme: 'Environment',
      geometry: 'point',
      refreshSeconds: 1800,
      color: '#22c55e',
      description: 'Hourly air quality from Queensland Government monitoring stations: PM2.5, PM10, ozone, NO2, SO2, CO, visibility with health ratings. `rating_level` 1 (very good) .. 6 (hazardous) = worst pollutant.',
      sourceUrl: 'https://www.qld.gov.au/environment/management/monitoring/air/air-monitoring/air-quality',
      tags: ['air quality', 'pollution', 'live'],
    },
  },
  {
    slug: 'waves',
    source: waves,
    features: () => waves.get(),
    meta: {
      title: 'Wave buoys (SEQ)',
      source: 'Queensland Government (DESI) Coastal Data System',
      theme: 'Environment',
      geometry: 'point',
      refreshSeconds: 1800,
      color: '#06b6d4',
      description: 'Latest readings from wave monitoring buoys off South East Queensland: significant & max wave height, periods, direction, sea surface temperature.',
      sourceUrl: 'https://www.qld.gov.au/environment/coasts-waterways/beach/monitoring',
      tags: ['waves', 'ocean', 'coast', 'live'],
    },
  },
  {
    slug: 'dam-levels',
    source: dams,
    features: () => dams.get(),
    meta: {
      title: 'Dam levels (Seqwater)',
      source: 'Seqwater',
      theme: 'Utilities',
      geometry: 'point',
      refreshSeconds: 3600,
      color: '#3b82f6',
      description: 'Current storage levels of Seqwater dams in South East Queensland (% full, volume ML, spilling status). Marker positions are approximate dam wall locations.',
      sourceUrl: 'https://www.seqwater.com.au/dam-levels',
      tags: ['water', 'dams', 'live'],
    },
  },
];
