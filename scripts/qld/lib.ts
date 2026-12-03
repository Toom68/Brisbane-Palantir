import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { dataPath } from '../../server/src/lib/paths.ts';
import type { GeometryKind } from '../../shared/types.ts';
import type { FC, QldLayer } from '../../server/src/providers/qld/types.ts';

export { BRISBANE_BBOX } from '../../server/src/providers/qld/types.ts';
export const OUT = dataPath('qld');
export const FORCE = process.argv.includes('--force');
export const UA = 'Mozilla/5.0 (BrisbanePalantir/1.0; open-data harvester)';
const MIN_FREE = 1.2e9;
const BUDGET = 300e6;

export const log = (...a: unknown[]) => console.log(`[qld ${new Date().toISOString().slice(11, 19)}]`, ...a);
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function getJson<T = any>(url: string, init: RequestInit & { timeoutMs?: number } = {}, retries = 2): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(init.timeoutMs ?? 60000),
        headers: { 'user-agent': UA, ...(init.headers ?? {}) },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.slice(0, 200)}`);
      return (await res.json()) as T;
    } catch (err) {
      if (i >= retries) throw err;
      await sleep(1500 * (i + 1));
    }
  }
}

export async function getText(url: string, timeoutMs = 120000): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

// Run fn over items with at most n in flight; errors are logged and yield undefined.
export async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        try {
          out[i] = await fn(items[i], i);
        } catch (err) {
          log('ERR', String((err as Error).message ?? err).slice(0, 300));
        }
      }
    }),
  );
  return out;
}

export function dirBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? dirBytes(p) : fs.statSync(p).size;
  }
  return n;
}

let used = -1;
export function checkDisk(extra = 0) {
  const s = fs.statfsSync(path.dirname(OUT));
  const free = s.bavail * s.bsize;
  if (free < MIN_FREE) throw new Error(`ABORT: only ${(free / 1e9).toFixed(2)} GB free on disk`);
  if (used < 0) used = dirBytes(OUT);
  used += extra;
  if (used > BUDGET) throw new Error(`ABORT: data/qld budget exceeded (${(used / 1e6).toFixed(0)} MB)`);
}

export function writeGeo(rel: string, fc: FC): number {
  const buf = zlib.gzipSync(JSON.stringify(fc), { level: 9 });
  checkDisk(buf.length);
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, buf);
  return buf.length;
}

export const geoExists = (rel: string) => !FORCE && fs.existsSync(path.join(OUT, rel));
export const geoSize = (rel: string) => fs.statSync(path.join(OUT, rel)).size;

export function readJson<T>(rel: string, fallback: T): T {
  const f = path.join(OUT, rel);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as T) : fallback;
}
export function writeJson(rel: string, v: unknown) {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(v));
}

// Persistent memo for slow probes (resumability). Keyed per cache file.
export function memo<T>(name: string) {
  const rel = `cache/${name}.json`;
  const store = readJson<Record<string, T>>(rel, {});
  let dirty = 0;
  const save = () => (dirty ? (writeJson(rel, store), (dirty = 0)) : undefined);
  return {
    async get(key: string, fn: () => Promise<T>): Promise<T> {
      if (!FORCE && key in store) return store[key];
      const v = await fn();
      store[key] = v;
      if (++dirty >= 25) save();
      return v;
    },
    save,
  };
}

export const slugify = (s: string, max = 70) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');

export function plain(s: unknown, max = 400): string | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\*\*|__|\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : t;
}

// Keyword-based theme assignment over a small fixed set.
const THEME_RULES: [RegExp, string][] = [
  [/\b(crash|road safety)/i, 'Transport'],
  [/\b(flood|bushfire|fire scar|fire history|cyclone|storm|tsunami|earthquake|hazard|erosion|landslide|acid sulfate|acid sulphate|disaster|inundation|storm tide|drought)/i, 'Hazards'],
  [/\b(school|education|kindergarten|university|tafe|student)/i, 'Education'],
  [/\b((?<!koala )hospital|health|clinic|medical|pharmac|doctor|ambulance service|dental|disease|hepatitis|mental)/i, 'Health'],
  [/\b(police|crime|emergency|ambulance|fire station|fire and rescue|defibrillator|surveillance|cctv|prison|correctional|justice|court|offender|youth detention)/i, 'Community and Safety'],
  [/\b(road|rail|railway|trains?\b|bus\b|buses|busway|ferry|tram|traffic|transport|cycle|bicycle|bikeway|airports?|ports?\b|helipads?|heliports?|landing grounds?|runways?|aerodromes?|wharf|jetty|boat ramp|vehicle|crash|bridge|tunnel|parking|tide gauge|maritime|pilotage|navigation)/i, 'Transport'],
  [/\b(census|population|seifa|socio-economic|demograph|income|household|dwelling|born overseas|aboriginal and torres|indigenous peoples|persons)/i, 'Demographics'],
  [/\b(geolog|borehole|mineral|mining|mine\b|mines|tenement|petroleum|coal|geophysic|seismic|exploration|quarry|soil)/i, 'Geoscience'],
  [/\b(heritage|archive|war memorial|museum|librar|cemeter|convict|immigra|passenger|18\d\d\b|historical (map|record|photo|aerial|orthophoto|cadastral|topographic))/i, 'History and Culture'],
  [/\b(electric|power|substation|energy|pipeline|telecom|masts?\b|tower|utility|utilities|water supply|sewer|infrastructure|dam wall|storage tank|charging|fuel|broadband|nbn|data cent)/i, 'Infrastructure'],
  [/\b(native title|indigenous land|land interests|freehold|transferable land|cadastr|parcel|property|planning|land use|zoning|development area|priority development|tenure|valuation|lot\b|building|built up|residential land|state development|regional plan|coastal management)/i, 'Property and Planning'],
  [/\b(water|pondage|wetland|river|creek|catchment|drainage|watercourse|groundwater|bore\b|lake|reservoir|estuar|marine|coast|wave|reef|bay\b|sea\b|oceans?)/i, 'Water and Marine'],
  [/\b(koala|wildlife|fauna|flora|vegetation|habitat|ecosystem|biodiversity|protected area|national park|conservation|environment|air quality|weed|pest|species|forest|nature refuge|biosecurity|pollut|emission|waste|recycl|climate)/i, 'Environment'],
  [/\b(tourism|tourist|recreation|park|sport|games|venue|stadium|playground|accommodation|attraction|events?\b|dining)/i, 'Recreation and Tourism'],
  [/\b(investment|capital statement|business|economy|employment|jobs|industry|retail|price|tax\b|taxation|trade|agricultur|crop|grazing|farm|fishery|fisheries)/i, 'Economy'],
  [/\b(electorate|electoral|local government|locality|localities|suburb|postcode|boundary|boundaries|statistical area|ward|division|region|mesh block|lga\b|sa[1-4]\b)/i, 'Boundaries'],
  [/\b(contract|disclosure|annual report|overseas travel|government|budget|expenditure|grants?\b|cabinet|consultan)/i, 'Government'],
];
export const matchTheme = (text: string): string | undefined => THEME_RULES.find(([re]) => re.test(text))?.[1];
export const guessTheme = (text: string, fallback = 'Government'): string => matchTheme(text) ?? fallback;

export const esriGeom = (g?: string): GeometryKind =>
  g === 'esriGeometryPoint' || g === 'esriGeometryMultipoint' ? 'point' : g === 'esriGeometryPolyline' ? 'line' : g === 'esriGeometryPolygon' ? 'polygon' : 'none';

export function fcGeom(fc: FC): GeometryKind {
  const kinds = new Set<GeometryKind>();
  for (const f of fc.features) {
    const t: string = f.geometry?.type ?? '';
    kinds.add(/Point/.test(t) ? 'point' : /LineString/.test(t) ? 'line' : /Polygon/.test(t) ? 'polygon' : 'mixed');
  }
  return kinds.size === 1 ? [...kinds][0] : kinds.size === 0 ? 'none' : 'mixed';
}

export function fcFields(fc: FC, max = 60) {
  const seen = new Map<string, string>();
  for (const f of fc.features.slice(0, 200))
    for (const [k, v] of Object.entries(f.properties ?? {})) if (!seen.has(k) && v != null) seen.set(k, typeof v);
  return [...seen].slice(0, max).map(([name, type]) => ({ name, type }));
}

// Minimum zoom so that a viewport holds roughly <= 3000 features (Brisbane bbox ~ zoom 9 viewport).
export const minZoomFor = (count: number) => Math.min(17, Math.max(10, Math.ceil(9 + Math.log(Math.max(count, 1) / 3000) / Math.log(4))));

export type StageResult = { layers: QldLayer[]; failures: string[] };
