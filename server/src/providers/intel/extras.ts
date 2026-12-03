// Extra keyless sources: iNaturalist wildlife observations (bbox-proxied, research grade).
import type { LayerEntry } from '../../../../shared/types.ts';
import { type BBox, type FC, type Feature, type IntelLayer, SerialQueue, getJson, qs } from './util.ts';

const INAT = 'https://api.inaturalist.org/v1/observations';
const inatQueue = new SerialQueue(); // iNaturalist asks for <= ~1 request/second

async function inat(bbox: BBox, extra: Record<string, string>): Promise<FC> {
  const [w, s, e, n] = bbox;
  const features: Feature[] = [];
  let total = 0;
  for (let page = 1; page <= 2; page++) {
    const j: any = await inatQueue.run(async () => {
      const r = await getJson(
        `${INAT}?${qs({ swlat: s, swlng: w, nelat: n, nelng: e, quality_grade: 'research', geoprivacy: 'open', per_page: 200, page, order_by: 'observed_on', order: 'desc', ...extra })}`,
        { timeoutMs: 30000 },
      );
      if (page === 1) await new Promise((res) => setTimeout(res, 1000)); // keep ~1 req/s across the queue
      return r;
    });
    total = j.total_results ?? 0;
    for (const o of j.results ?? []) {
      const [lat, lon] = String(o.location ?? '').split(',').map(Number);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const t = o.taxon ?? {};
      const photo = o.photos?.[0]?.url as string | undefined;
      features.push({
        type: 'Feature',
        id: o.id,
        geometry: { type: 'Point', coordinates: [lon, lat] },
        properties: {
          title: `${t.preferred_common_name ?? t.name ?? 'Unknown taxon'}${t.preferred_common_name && t.name ? ` (${t.name})` : ''}`,
          common_name: t.preferred_common_name ?? null,
          scientific_name: t.name ?? null,
          group: t.iconic_taxon_name ?? null,
          threatened: Boolean(t.threatened),
          introduced: Boolean(t.introduced),
          observed_on: o.observed_on ?? null,
          place: o.place_guess ?? null,
          observer: o.user?.login ?? null,
          image: photo ? photo.replace('/square.', '/medium.') : null,
          url: o.uri ?? `https://www.inaturalist.org/observations/${o.id}`,
        },
      });
    }
    if (features.length >= total || (j.results ?? []).length < 200) break;
  }
  return features.length < total ? { type: 'FeatureCollection', features, truncated: true, total } : { type: 'FeatureCollection', features, total };
}

const fields = [
  { name: 'common_name' },
  { name: 'scientific_name' },
  { name: 'group' },
  { name: 'observed_on' },
  { name: 'place' },
  { name: 'image', type: 'url' },
  { name: 'url', type: 'url' },
];
const yearAgo = () => new Date(Date.now() - 365 * 86400_000).toISOString().slice(0, 10);

const entry = (slug: string, e: Partial<LayerEntry>): LayerEntry => ({
  id: `intel:${slug}`,
  provider: 'intel',
  source: 'iNaturalist',
  title: '',
  theme: 'Environment',
  kind: 'remote-geo',
  geometry: 'point',
  dataUrl: `/api/intel/geo/${slug}`,
  minZoom: 12,
  fields,
  sourceUrl: 'https://www.inaturalist.org/',
  tags: ['wildlife', 'biodiversity', 'citizen science'],
  ...e,
});

export const extraLayers: IntelLayer[] = [
  {
    entry: entry('inat-observations', {
      title: 'Wildlife observations — last 12 months (iNaturalist)',
      description:
        'Research-grade iNaturalist observations (plants, birds, insects, reptiles, mammals, fungi…) from the last 12 months within the current map view, newest first (up to 400 per view), with photos. Citizen science data via the public iNaturalist API.',
      color: '#16a34a',
    }),
    geo: (bbox) => inat(bbox!, { d1: yearAgo() }),
  },
  {
    entry: entry('inat-threatened', {
      title: 'Threatened species sightings (iNaturalist)',
      description:
        'Research-grade iNaturalist observations of threatened taxa (IUCN / national / state listings) within the current map view, newest first (up to 400 per view). Locations of sensitive species are obscured by iNaturalist and excluded here.',
      color: '#b91c1c',
      minZoom: 10,
      tags: ['wildlife', 'threatened species', 'biodiversity'],
    }),
    geo: (bbox) => inat(bbox!, { threatened: 'true' }),
  },
  {
    entry: entry('inat-introduced', {
      title: 'Introduced and invasive species sightings (iNaturalist)',
      description:
        'Research-grade iNaturalist observations of introduced (non-native) taxa in the last 12 months within the current map view — cane toads, weeds, feral animals and more. Useful for biosecurity and pest management.',
      color: '#ca8a04',
      tags: ['wildlife', 'invasive species', 'biosecurity'],
    }),
    geo: (bbox) => inat(bbox!, { introduced: 'true', place_id: '6744', d1: yearAgo() }),
  },
];
