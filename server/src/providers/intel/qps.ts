// Queensland Police Service crime data:
//  - QPS online crime map API (offence locations, last 5 years, by ABS mesh block) → mesh-block and SA2 choropleths for
//    Greater Brisbane plus a recent-offences table;
//  - QPS open crime statistics (monthly offence numbers by police division, S3 CSV) → division choropleth + monthly table;
//  - QPS speed camera site lists (tables).
import { Readable } from 'node:stream';
import { parse } from 'csv-parse';
import type { FieldInfo, LayerEntry } from '../../../../shared/types.ts';
import { TtlCache } from '../../lib/http.ts';
import { csvTable, type Table } from './formats.ts';
import {
  type FC,
  type Feature,
  type IntelLayer,
  type Props,
  UA,
  cachedJson,
  geoCache,
  getBuffer,
  getCount,
  getJson,
  mapLimit,
  metaCache,
  pageRows,
  registerLoader,
  simplifyGeom,
  tableCache,
} from './util.ts';

const API = 'https://a5c7zwf7e5.execute-api.ap-southeast-2.amazonaws.com/dev';
const S3 = 'https://open-crime-data.s3-ap-southeast-2.amazonaws.com';
const ABS = 'https://geo.abs.gov.au/arcgis/rest/services/ASGS2021';
const LGAS = ['Brisbane', 'Moreton Bay', 'Logan', 'Ipswich', 'Redland'];
const DAYS = 90;
const SEQ_DISTRICTS = new Set(['NORTH BRISBANE', 'SOUTH BRISBANE', 'MORETON', 'LOGAN', 'IPSWICH', 'GOLD COAST', 'SUNSHINE COAST']);
const SOURCE = 'Queensland Police Service';

// ---- offence locations (crime map API) -------------------------------------------------------------
type OffRow = [type: string, date: string, postcode: string, lga: string, mb: string];
interface Offences { from: string; to: string; rows: OffRow[] }

const mdy = (d: Date) => `${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}-${d.getUTCFullYear()}`;

registerLoader('qps', async (name) => {
  if (name === 'offences') {
    const end = new Date();
    const start = new Date(end.getTime() - DAYS * 86400_000);
    const rows: OffRow[] = [];
    for (const lga of LGAS) {
      const url = `${API}/offences?locationType=LGA&locationName=${encodeURIComponent(lga)}&startDate=${mdy(start)}&endDate=${mdy(end)}&format=JSON`;
      const j = await getJson<any[]>(url, { timeoutMs: 120000 });
      if (!Array.isArray(j)) throw new Error(`QPS offences ${lga}: unexpected response`);
      for (const r of j) rows.push([r.Type, r.Date, r.Postcode, lga, r['ABS Meshblock']]);
    }
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10), rows } satisfies Offences;
  }
  if (name === 'division-shapes') {
    const areas = await operationalAreas();
    const seq = areas.filter((a) => SEQ_DISTRICTS.has(a.district));
    const shapes: Record<string, unknown> = {};
    await mapLimit(seq, 4, async (a) => {
      const j = await getJson<any>(`${API}/locations?locationType=DIVISION&locationName=${encodeURIComponent(titleCase(a.division))}`, { timeoutMs: 60000 });
      const g = j?.[0]?.features?.[0]?.geometry;
      if (g) shapes[a.division] = simplifyGeom(g, 0.0002, 5);
    });
    if (!Object.keys(shapes).length) throw new Error('no QPS division shapes');
    return shapes;
  }
  if (name === 'division-monthly') return (await divisionStats()).monthly;
  throw new Error(`unknown qps key ${name}`);
});

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s-'(])([a-z])/g, (_, a, b) => a + b.toUpperCase());

const offMem = new TtlCache<Offences>(10 * 60_000, 1);
const offences = () => offMem.get('o', () => cachedJson<Offences>(tableCache, 'qps:offences'));

// Major offence groups used as choropleth properties (names as in the crime map API).
const GROUPS: [string, string][] = [
  ['assault', 'Assault'],
  ['unlawful_entry', 'Unlawful Entry'],
  ['other_theft', 'Other Theft (excl. Unlawful Entry)'],
  ['property_damage', 'Other Property Damage'],
  ['vehicle_theft', 'Unlawful Use of Motor Vehicle'],
  ['drug', 'Drug Offences'],
  ['fraud', 'Fraud'],
  ['good_order', 'Good Order Offences'],
  ['traffic', 'Traffic and Related Offences'],
  ['robbery', 'Robbery'],
  ['weapons', 'Weapons Act Offences'],
];

interface Agg { total: number; byType: Map<string, number>; lga: string; postcode: string }
function aggregate(rows: OffRow[], key: (r: OffRow) => string | undefined): Map<string, Agg> {
  const m = new Map<string, Agg>();
  for (const r of rows) {
    const k = key(r);
    if (!k) continue;
    let a = m.get(k);
    if (!a) m.set(k, (a = { total: 0, byType: new Map(), lga: r[3], postcode: r[2] }));
    a.total++;
    a.byType.set(r[0], (a.byType.get(r[0]) ?? 0) + 1);
  }
  return m;
}
function aggProps(a: Agg): Props {
  const top = [...a.byType].sort((x, y) => y[1] - x[1])[0];
  const p: Props = { total_offences: a.total, top_offence: top?.[0] ?? null };
  for (const [k, name] of GROUPS) p[k] = a.byType.get(name) ?? 0;
  p.other = a.total - GROUPS.reduce((s, [k]) => s + (p[k] as number), 0);
  return p;
}

async function absQuery(layer: string, codeField: string, codes: string[], outFields: string, offset: number): Promise<Feature[]> {
  const out: Feature[] = [];
  const batches: string[][] = [];
  for (let i = 0; i < codes.length; i += 400) batches.push(codes.slice(i, i + 400));
  await mapLimit(batches, 3, async (b) => {
    const body = new URLSearchParams({
      where: `${codeField} IN (${b.map((c) => `'${c.replace(/'/g, '')}'`).join(',')})`,
      outFields,
      returnGeometry: 'true',
      outSR: '4326',
      maxAllowableOffset: String(offset),
      geometryPrecision: '5',
      f: 'geojson',
    });
    const res = await fetch(`${ABS}/${layer}/MapServer/0/query`, { method: 'POST', body, headers: { 'user-agent': UA }, signal: AbortSignal.timeout(90000) });
    if (!res.ok) throw new Error(`ABS ${layer} HTTP ${res.status}`);
    const j: any = await res.json();
    if (j.error) throw new Error(`ABS ${layer}: ${j.error.message}`);
    out.push(...(j.features ?? []));
  });
  return out;
}

async function meshblockLayer(): Promise<FC> {
  const o = await offences();
  const agg = aggregate(o.rows, (r) => r[4] || undefined);
  const feats = await absQuery('MB', 'mb_code_2021', [...agg.keys()], 'mb_code_2021,mb_category_2021,sa2_code_2021,sa2_name_2021', 0.00003);
  const features: Feature[] = feats.map((f) => {
    const p = f.properties as any;
    const a = agg.get(p.mb_code_2021)!;
    return {
      type: 'Feature',
      id: p.mb_code_2021,
      geometry: f.geometry,
      properties: {
        title: `${p.sa2_name_2021} (${String(p.mb_category_2021 ?? '').toLowerCase()} mesh block): ${a.total} offence${a.total === 1 ? '' : 's'}`,
        mb_code: p.mb_code_2021,
        mb_category: p.mb_category_2021,
        sa2_code: p.sa2_code_2021,
        sa2_name: p.sa2_name_2021,
        lga: a.lga,
        postcode: a.postcode,
        ...aggProps(a),
        period_from: o.from,
        period_to: o.to,
      },
    };
  });
  return { type: 'FeatureCollection', features, period: { from: o.from, to: o.to } };
}

async function sa2Layer(): Promise<FC> {
  const mb = await cachedJson<FC>(geoCache, 'layer:qps-crime-meshblocks');
  const o = await offences();
  const mbToSa2 = new Map<string, [string, string]>();
  for (const f of mb.features) mbToSa2.set(String(f.properties.mb_code), [String(f.properties.sa2_code), String(f.properties.sa2_name)]);
  const agg = aggregate(o.rows, (r) => mbToSa2.get(r[4])?.[0]);
  const feats = await absQuery('SA2', 'sa2_code_2021', [...agg.keys()], 'sa2_code_2021,sa2_name_2021,sa3_name_2021,area_albers_sqkm', 0.0002);
  const features: Feature[] = feats.map((f) => {
    const p = f.properties as any;
    const a = agg.get(p.sa2_code_2021)!;
    const area = Number(p.area_albers_sqkm) || null;
    return {
      type: 'Feature',
      id: p.sa2_code_2021,
      geometry: f.geometry,
      properties: {
        title: `${p.sa2_name_2021}: ${a.total} offences (last ${DAYS} days)`,
        sa2_code: p.sa2_code_2021,
        sa2_name: p.sa2_name_2021,
        sa3_name: p.sa3_name_2021,
        lga: a.lga,
        area_sqkm: area ? Math.round(area * 100) / 100 : null,
        offences_per_sqkm: area ? Math.round((a.total / area) * 10) / 10 : null,
        ...aggProps(a),
        period_from: o.from,
        period_to: o.to,
      },
    };
  });
  return { type: 'FeatureCollection', features, period: { from: o.from, to: o.to } };
}

// ---- division statistics (S3 CSV, streamed) ---------------------------------------------------------
interface Area { division: string; patrol: string; district: string; region: string; area: number }
const areasMem = new TtlCache<Area[]>(6 * 3600_000, 1);
const operationalAreas = () =>
  areasMem.get('a', async () => {
    const t = csvTable(await getBuffer(`${S3}/Crime%20Statistics/QPS%20Operational%20Areas.csv`));
    return t.rows.map((r) => ({
      division: String(r['Division']).toUpperCase(),
      patrol: String(r['Patrol Group']),
      district: String(r['District']).toUpperCase(),
      region: String(r['Region']),
      area: Number(r['Area (sq km)']) || 0,
    }));
  });

const TOP_COLS = ['Offences Against the Person', 'Offences Against Property', 'Other Offences'];
const DIV_COLS: [string, string][] = [
  ['person', 'Offences Against the Person'],
  ['property', 'Offences Against Property'],
  ['other_offences', 'Other Offences'],
  ['assault', 'Assault'],
  ['sexual', 'Sexual Offences'],
  ['robbery', 'Robbery'],
  ['unlawful_entry', 'Unlawful Entry'],
  ['property_damage', 'Other Property Damage'],
  ['vehicle_theft', 'Unlawful Use of Motor Vehicle'],
  ['other_theft', 'Other Theft (excl. Unlawful Entry)'],
  ['fraud', 'Fraud'],
  ['drug', 'Drug Offences'],
  ['dv_order_breach', 'Breach Domestic Violence Protection Order'],
  ['weapons', 'Weapons Act Offences'],
  ['good_order', 'Good Order Offences'],
  ['traffic', 'Traffic and Related Offences'],
];
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const monthIdx = (s: string) => {
  const m = MONTHS.indexOf(s.slice(0, 3).toUpperCase());
  const y = Number(s.slice(3));
  return m < 0 || !Number.isFinite(y) ? -1 : (2000 + y) * 12 + m;
};
const monthIso = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;

interface DivStats { latest: string; monthly: Props[] }
const divMem = new TtlCache<DivStats>(10 * 60_000, 1);
const divisionStats = () =>
  divMem.get('d', async () => {
    const areas = await operationalAreas();
    const seq = new Map(areas.filter((a) => SEQ_DISTRICTS.has(a.district)).map((a) => [a.division, a]));
    const res = await fetch(`${S3}/Crime%20Statistics/division_Reported_Offences_Number.csv`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(300000) });
    if (!res.ok || !res.body) throw new Error(`QPS division CSV HTTP ${res.status}`);
    const parser = Readable.fromWeb(res.body as any).pipe(parse({ columns: true, bom: true, relax_column_count: true, skip_empty_lines: true }));
    const monthly: Props[] = [];
    let latest = -1;
    for await (const r of parser as AsyncIterable<Record<string, string>>) {
      const div = String(r['Division'] ?? '').toUpperCase();
      const a = seq.get(div);
      if (!a) continue;
      const mi = monthIdx(String(r['Month Year'] ?? ''));
      if (mi < 0) continue;
      if (mi > latest) latest = mi;
      const row: Props = { division: titleCase(div), district: titleCase(a.district), month: monthIso(mi) };
      row.total = TOP_COLS.reduce((s, c) => s + (Number(r[c]) || 0), 0);
      for (const [k, c] of DIV_COLS) row[k] = Number(r[c]) || 0;
      monthly.push(row);
    }
    if (!monthly.length) throw new Error('QPS division CSV: no SEQ rows');
    return { latest: monthIso(latest), monthly };
  });

async function divisionLayer(): Promise<FC> {
  const [stats, shapes, areas] = await Promise.all([divisionStats(), cachedJson<Record<string, any>>(metaCache, 'qps:division-shapes'), operationalAreas()]);
  const [ly, lm] = stats.latest.split('-').map(Number);
  const latest = ly * 12 + lm - 1;
  const iso = (i: number) => monthIso(i);
  const last12 = new Set(Array.from({ length: 12 }, (_, i) => iso(latest - i)));
  const prev12 = new Set(Array.from({ length: 12 }, (_, i) => iso(latest - 12 - i)));
  const sums = new Map<string, { cur: Props; prev: number }>();
  for (const r of stats.monthly) {
    const k = String(r.division).toUpperCase();
    let s = sums.get(k);
    if (!s) sums.set(k, (s = { cur: { total: 0, ...Object.fromEntries(DIV_COLS.map(([c]) => [c, 0])) }, prev: 0 }));
    if (last12.has(String(r.month))) for (const c of ['total', ...DIV_COLS.map(([c]) => c)]) (s.cur[c] as number) += r[c] as number;
    else if (prev12.has(String(r.month))) s.prev += r.total as number;
  }
  const byDiv = new Map(areas.map((a) => [a.division, a]));
  const features: Feature[] = [];
  for (const [div, g] of Object.entries(shapes)) {
    const s = sums.get(div);
    const a = byDiv.get(div);
    if (!s || !a) continue;
    const total = s.cur.total as number;
    features.push({
      type: 'Feature',
      id: div,
      geometry: g,
      properties: {
        title: `${titleCase(div)} division: ${total.toLocaleString('en-AU')} offences (12 months to ${stats.latest})`,
        division: titleCase(div),
        patrol_group: titleCase(a.patrol),
        district: titleCase(a.district),
        region: titleCase(a.region),
        area_sqkm: a.area,
        total_offences_12m: total,
        previous_12m: s.prev,
        change_pct: s.prev ? Math.round(((total - s.prev) / s.prev) * 1000) / 10 : null,
        offences_per_sqkm: a.area ? Math.round((total / a.area) * 10) / 10 : null,
        ...Object.fromEntries(DIV_COLS.map(([c]) => [c, s.cur[c]])),
        period_to: stats.latest,
      },
    });
  }
  return { type: 'FeatureCollection', features, period: { months: 12, to: stats.latest } };
}

// ---- layer definitions ------------------------------------------------------------------------------
const base = (slug: string, e: Omit<LayerEntry, 'id' | 'provider' | 'source'> & { source?: string }): LayerEntry => ({
  id: `intel:${slug}`,
  provider: 'intel',
  source: SOURCE,
  dataUrl: e.kind === 'table' ? undefined : `/api/intel/geo/${slug}`,
  recordsUrl: `/api/intel/records/${slug}`,
  featureCount: getCount(slug),
  tags: ['crime', 'police', 'QPS'],
  ...e,
});

const offFields: FieldInfo[] = [
  { name: 'type', label: 'Offence type' },
  { name: 'date', label: 'Date/time' },
  { name: 'postcode', label: 'Postcode' },
  { name: 'lga', label: 'Local government area' },
  { name: 'mesh_block', label: 'ABS mesh block (2021)' },
];
const choroFields: FieldInfo[] = [
  { name: 'total_offences', type: 'number' },
  { name: 'top_offence' },
  ...GROUPS.map(([k, n]) => ({ name: k, label: n, type: 'number' })),
  { name: 'other', type: 'number' },
];

const cameraTable = (url: string) => {
  const mem = new TtlCache<Table>(10 * 60_000, 1);
  return async (q: { limit: number; offset: number; q?: string }) => {
    const t = await mem.get('t', () => cachedJson<Table>(tableCache, `csv:${url}`));
    return pageRows(t.rows, q, t.fields);
  };
};
const MSC = `${S3}/Crime%20Statistics/QPSActive_parkedMSCamera.csv`;
const RSCT = `${S3}/Crime%20Statistics/RSCT_sites.csv`;

export const qpsLayers: IntelLayer[] = [
  {
    entry: base('qps-crime-meshblocks', {
      title: `Reported offences by mesh block — last ${DAYS} days (QPS)`,
      description: `Offences reported to Queensland Police in the last ${DAYS} days across Brisbane, Moreton Bay, Logan, Ipswich and Redland, aggregated to ABS 2021 mesh blocks (choropleth-ready: total_offences plus counts per offence group). From the QPS online crime map API; refreshed daily.`,
      theme: 'Crime',
      kind: 'static-geo',
      geometry: 'polygon',
      color: '#dc2626',
      fields: [{ name: 'sa2_name' }, { name: 'mb_category' }, { name: 'lga' }, ...choroFields],
      sourceUrl: 'https://www.police.qld.gov.au/maps-and-statistics',
    }),
    geo: meshblockLayer,
  },
  {
    entry: base('qps-crime-sa2', {
      title: `Reported offences by suburb area (SA2) — last ${DAYS} days (QPS)`,
      description: `Offences reported to Queensland Police in the last ${DAYS} days aggregated to ABS SA2 areas (suburb-sized) across Greater Brisbane, with counts per offence group and offences per square kilometre. Derived from the QPS crime map API and ABS boundaries.`,
      theme: 'Crime',
      kind: 'static-geo',
      geometry: 'polygon',
      color: '#b91c1c',
      fields: [{ name: 'sa2_name' }, { name: 'sa3_name' }, { name: 'offences_per_sqkm', type: 'number' }, ...choroFields],
      sourceUrl: 'https://www.police.qld.gov.au/maps-and-statistics',
    }),
    geo: sa2Layer,
  },
  {
    entry: base('qps-crime-divisions', {
      title: 'Offences by police division — last 12 months (QPS)',
      description:
        'QPS police divisions in South East Queensland (Brisbane, Moreton, Logan, Ipswich, Gold Coast and Sunshine Coast districts) with reported offence totals for the latest 12 months, the previous 12 months, % change, density and counts by offence category. Source: QPS open crime statistics.',
      theme: 'Crime',
      kind: 'static-geo',
      geometry: 'polygon',
      color: '#7f1d1d',
      fields: [
        { name: 'division' },
        { name: 'district' },
        { name: 'total_offences_12m', type: 'number' },
        { name: 'previous_12m', type: 'number' },
        { name: 'change_pct', type: 'number' },
        { name: 'offences_per_sqkm', type: 'number' },
        ...DIV_COLS.map(([k, n]) => ({ name: k, label: n, type: 'number' })),
      ],
      sourceUrl: 'https://www.data.qld.gov.au/dataset/offence-numbers-police-divisions-monthly-from-july-2001',
    }),
    geo: divisionLayer,
  },
  {
    entry: base('qps-offences-recent', {
      title: `Recent offences — Greater Brisbane, last ${DAYS} days (QPS)`,
      description: `Individual offences reported in the last ${DAYS} days in Brisbane, Moreton Bay, Logan, Ipswich and Redland LGAs: offence type, date/time, postcode and ABS mesh block. Search by type, postcode or LGA. Source: QPS online crime map API.`,
      theme: 'Crime',
      kind: 'table',
      geometry: 'none',
      fields: offFields,
      sourceUrl: 'https://www.police.qld.gov.au/maps-and-statistics',
    }),
    records: async (q) => {
      const o = await offences();
      const rows = o.rows.map(([type, date, postcode, lga, mesh_block]) => ({ type, date, postcode, lga, mesh_block }));
      rows.sort((a, b) => (a.date < b.date ? 1 : -1));
      return pageRows(rows, q, offFields);
    },
  },
  {
    entry: base('qps-division-monthly', {
      title: 'Monthly offences by police division — SEQ (QPS)',
      description: 'Monthly reported offence numbers since July 2001 for every QPS division in South East Queensland, with totals and major offence categories. Source: QPS open crime statistics (division_Reported_Offences_Number.csv).',
      theme: 'Crime',
      kind: 'table',
      geometry: 'none',
      fields: [{ name: 'division' }, { name: 'district' }, { name: 'month' }, { name: 'total', type: 'number' }, ...DIV_COLS.map(([k, n]) => ({ name: k, label: n, type: 'number' }))],
      sourceUrl: 'https://www.data.qld.gov.au/dataset/offence-numbers-police-divisions-monthly-from-july-2001',
    }),
    records: async (q) => {
      const rows = await cachedJson<Props[]>(tableCache, 'qps:division-monthly');
      return pageRows([...rows].sort((a, b) => (a.month! < b.month! ? 1 : -1)), q);
    },
  },
  {
    entry: base('qps-mobile-speed-camera-sites', {
      title: 'Mobile speed camera sites — Queensland (QPS)',
      description: 'Active and parked mobile speed camera sites across Queensland (site number, type, status and location descriptor). Filter by suburb name, e.g. "Brisbane". Source: QPS, updated quarterly.',
      theme: 'Transport',
      kind: 'table',
      geometry: 'none',
      sourceUrl: 'https://www.data.qld.gov.au/dataset/active-mobile-speed-camera-sites',
      tags: ['speed camera', 'police', 'QPS'],
    }),
    records: cameraTable(MSC),
  },
  {
    entry: base('qps-safety-camera-sites', {
      title: 'Red light / fixed speed camera sites (QPS)',
      description: 'Road safety camera sites (site code, location and active/parked status) published by QPS. Source: RSCT_sites.csv on the QPS open data bucket.',
      theme: 'Transport',
      kind: 'table',
      geometry: 'none',
      sourceUrl: 'https://www.data.qld.gov.au/dataset/active-mobile-speed-camera-sites',
      tags: ['speed camera', 'red light camera', 'police', 'QPS'],
    }),
    records: cameraTable(RSCT),
  },
];
