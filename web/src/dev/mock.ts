// DEV-ONLY mock data (enable with ?mock in the URL during `npm run dev:web`). Never used in production builds.
import type { Feature, FeatureCollection } from 'geojson';
import type { CatalogEntry, TransitMode, VehicleCollection } from '../types.ts';

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

const CENTER: [number, number] = [153.025, -27.47];
const MODES: TransitMode[] = ['bus', 'bus', 'bus', 'bus', 'bus', 'bus', 'rail', 'ferry', 'tram'];
const COLORS = ['#e11d48', '#2563eb', '#16a34a', '#f59e0b', '#9333ea', '#0891b2', '#ea580c', '#475569'];

interface MockVeh {
  id: string;
  cx: number;
  cy: number;
  r: number;
  w: number;
  phase: number;
  mode: TransitMode;
  route: number;
}
let fleet: MockVeh[] | null = null;
function getFleet() {
  if (fleet) return fleet;
  const r = rng(42);
  fleet = Array.from({ length: 1800 }, (_, i) => ({
    id: `M${i}`,
    cx: CENTER[0] + (r() - 0.5) * 0.5,
    cy: CENTER[1] + (r() - 0.5) * 0.45,
    r: 0.005 + r() * 0.04,
    w: (r() < 0.5 ? -1 : 1) * (0.00025 + r() * 0.0006),
    phase: r() * Math.PI * 2,
    mode: MODES[Math.floor(r() * MODES.length)],
    route: Math.floor(r() * 120),
  }));
  return fleet;
}

export function mockVehicles(): VehicleCollection {
  const t = Date.now() / 1000;
  const features = getFleet().map((v) => {
    const a = v.phase + v.w * t;
    const x = v.cx + v.r * Math.cos(a);
    const y = v.cy + v.r * Math.sin(a) * 0.9;
    const bearing = ((Math.atan2(-Math.sin(a) * Math.sign(v.w), Math.cos(a) * Math.sign(v.w)) * 180) / Math.PI + 360) % 360;
    return {
      type: 'Feature' as const,
      geometry: { type: 'Point' as const, coordinates: [x, y] },
      properties: {
        id: v.id,
        label: v.id,
        routeId: `R${v.route}`,
        routeShortName: v.mode === 'rail' ? 'BNSH' : String(100 + v.route),
        routeColor: COLORS[v.route % COLORS.length],
        mode: v.mode,
        headsign: 'City',
        bearing,
        speed: 9,
        delaySeconds: ((v.route * 37) % 600) - 120,
        timestamp: Math.floor(t),
      },
    };
  });
  return { type: 'FeatureCollection', features, timestamp: Math.floor(t) };
}

function dataUrl(fc: FeatureCollection) {
  return 'data:application/json,' + encodeURIComponent(JSON.stringify(fc));
}

export function mockCatalog(): CatalogEntry[] {
  const r = rng(7);
  const pts: Feature[] = Array.from({ length: 3000 }, (_, i) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [CENTER[0] + (r() - 0.5) * 0.4, CENTER[1] + (r() - 0.5) * 0.4] },
    properties: { name: `Mock asset ${i}`, kind: 'bench', url: 'https://www.brisbane.qld.gov.au' },
  }));
  const polys: Feature[] = Array.from({ length: 60 }, (_, i) => {
    const x = CENTER[0] + (r() - 0.5) * 0.3;
    const y = CENTER[1] + (r() - 0.5) * 0.3;
    const d = 0.004 + r() * 0.01;
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] },
      properties: { park_name: `Mock park ${i}`, area_ha: Math.round(r() * 100) / 10 },
    };
  });
  const base = { source: 'Mock', provider: 'bcc' } as const;
  const list: CatalogEntry[] = [
    { ...base, id: 'mock:points', title: 'Mock benches (3,000 points)', theme: 'Parks', kind: 'static-geo', geometry: 'point', dataUrl: dataUrl({ type: 'FeatureCollection', features: pts }) },
    { ...base, id: 'mock:parks', title: 'Mock parks', theme: 'Parks', kind: 'static-geo', geometry: 'polygon', dataUrl: dataUrl({ type: 'FeatureCollection', features: polys }) },
  ];
  for (let i = 0; i < 1900; i++)
    list.push({ ...base, id: `mock:archive-${i}`, title: `Superseded City Plan overlay ${i}`, theme: 'Archive — Superseded City Plan', kind: 'remote-geo', geometry: 'polygon', minZoom: 14, dataUrl: '/api/none' });
  for (let i = 0; i < 400; i++)
    list.push({ ...base, id: `mock:t-${i}`, title: `Mock table dataset ${i}`, theme: ['Community', 'Environment', 'Transport', 'Property and Planning'][i % 4], kind: 'table', geometry: 'none', recordsUrl: '/api/none' });
  return list;
}
