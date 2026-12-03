// ACMA Register of Radiocommunications Licences: transmitter/receiver site locations via the public Spectrum Licensing API
// (keyless, 2,000 records per call). All Queensland sites are paged once a day and filtered to Greater Brisbane.
import type { IntelLayer } from './util.ts';
import { type FC, type Feature, GREATER, getCount, getJson, inBox, mapLimit, point } from './util.ts';

const API = 'https://api.acma.gov.au/SpectrumLicensingAPIOuterService/OuterService.svc';
const PAGE = 2000;

const OPERATORS: [RegExp, string][] = [
  [/telstra/i, 'Telstra'],
  [/optus/i, 'Optus'],
  [/vodafone|\bvha\b|\btpg\b|hutchison/i, 'TPG / Vodafone'],
  [/\bcrane\b|^TC\d/i, 'Construction crane'],
  [/\bnbn\b/i, 'NBN Co'],
  [/\bqld communications|queensland government|qgcn|\bqps\b|police|\bqas\b|ambulance|fire|emergency|\bses\b|grn\b/i, 'Government / emergency'],
  [/airservices|airport|\bair ?traffic|\bnav/i, 'Aviation'],
  [/broadcast|\btv\b|television|radio|nine network|seven network|network ten|\babc\b|\bsbs\b|broadcast australia|bai\b|\bfm\b/i, 'Broadcast'],
  [/\brail|translink|\bbus(way)?\b|\bport of brisbane\b/i, 'Transport'],
  [/energex|powerlink|energy queensland|ergon|seqwater|urban utilities|unitywater|\bwater (treatment|reservoir|tower|tank)|\breservoir\b|substation|\bgas\b|apa group/i, 'Utilities'],
  [/council|\bbcc\b/i, 'Council'],
  [/hospital|health/i, 'Health'],
  [/school|universit|college|tafe/i, 'Education'],
  [/defence|army|navy|raaf|enoggera|amberley/i, 'Defence'],
];
const operatorOf = (name: string) => OPERATORS.find(([re]) => re.test(name))?.[1] ?? 'Other';

async function loadSites(): Promise<FC> {
  const first = await getJson<any>(`${API}/SiteSearchJSON/QLD?searchField=STATE&resultsLimit=${PAGE}&offset=0`, { timeoutMs: 180000 });
  const total = Number(first.Site?.[0]?.TOTAL_RESULT ?? 0);
  const pages = Array.from({ length: Math.max(0, Math.ceil(total / PAGE) - 1) }, (_, i) => (i + 1) * PAGE);
  const all: any[] = [...(first.Site ?? [])];
  let failed = 0;
  await mapLimit(pages, 2, async (offset) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const j = await getJson<any>(`${API}/SiteSearchJSON/QLD?searchField=STATE&resultsLimit=${PAGE}&offset=${offset}`, { timeoutMs: 180000 });
        all.push(...(j.Site ?? []));
        return;
      } catch {}
    }
    failed++;
  });
  if (failed > pages.length / 2) throw new Error(`ACMA: ${failed}/${pages.length + 1} pages failed`);
  const seen = new Set<string>();
  const features: Feature[] = [];
  for (const s of all) {
    const lon = Number(s.LONGITUDE), lat = Number(s.LATITUDE);
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !inBox(lon, lat, GREATER) || seen.has(s.SITE_ID)) continue;
    seen.add(s.SITE_ID);
    const name = String(s.LONG_NAME ?? '').trim();
    features.push({
      type: 'Feature',
      id: s.SITE_ID,
      geometry: point(lon, lat),
      properties: {
        title: name || `ACMA site ${s.SITE_ID}`,
        site_id: s.SITE_ID,
        operator: operatorOf(name),
        city: s.CITY ?? null,
        postcode: s.POSTCODE ?? null,
        density_area: s.DESCRIPTION ?? null,
        details_url: `https://web.acma.gov.au/rrl/site_search.site_lookup?pSITE_ID=${s.SITE_ID}`,
      },
    });
  }
  return { type: 'FeatureCollection', features, ...(failed ? { partial: true } : {}) };
}

export const acmaLayers: IntelLayer[] = [
  {
    entry: {
      id: 'intel:acma-sites',
      provider: 'intel',
      source: 'Australian Communications and Media Authority (RRL)',
      title: 'Radiocommunications sites — ACMA register',
      description:
        'Licensed radio transmitter/receiver sites from the ACMA Register of Radiocommunications Licences across Greater Brisbane: mobile base stations (Telstra, Optus, TPG), broadcast, emergency services, aviation, utilities and private radio. Operator is inferred from the site name. Refreshed daily from the ACMA API.',
      theme: 'Telecommunications',
      kind: 'static-geo',
      geometry: 'point',
      dataUrl: '/api/intel/geo/acma-sites',
      recordsUrl: '/api/intel/records/acma-sites',
      featureCount: getCount('acma-sites'),
      color: '#0891b2',
      fields: [{ name: 'site_id' }, { name: 'operator' }, { name: 'city' }, { name: 'postcode' }, { name: 'density_area' }, { name: 'details_url', type: 'url' }],
      sourceUrl: 'https://www.acma.gov.au/radiocomms-licence-data',
      tags: ['radio', 'mobile', 'transmitters', 'spectrum', 'slow'],
    },
    // Paging all QLD sites takes a few minutes; tagged 'slow' so index.ts builds it in the background.
    geo: loadSites,
  },
];
