// Wikidata geotagged entities within the Brisbane bbox (landmarks, heritage places, schools, buildings, companies…),
// via the public SPARQL endpoint. Three light queries (labels, properties, type labels) instead of one heavy one.
import {
  type FC,
  type Feature,
  type IntelLayer,
  BRISBANE,
  SerialQueue,
  UA,
  cachedJson,
  geoCache,
  getCount,
  getJson,
  qs,
} from './util.ts';

const SPARQL = 'https://query.wikidata.org/sparql';
const queue = new SerialQueue();
const [W, S, E, N] = BRISBANE;
const BOX = `SERVICE wikibase:box { ?item wdt:P625 ?loc . bd:serviceParam wikibase:cornerSouthWest "Point(${W} ${S})"^^geo:wktLiteral . bd:serviceParam wikibase:cornerNorthEast "Point(${E} ${N})"^^geo:wktLiteral . }`;

const sparql = (query: string) =>
  queue.run(async () => {
    const j = await getJson<any>(`${SPARQL}?${qs({ query, format: 'json' })}`, {
      timeoutMs: 90000,
      headers: { accept: 'application/sparql-results+json', 'user-agent': UA },
    });
    return (j.results?.bindings ?? []) as Record<string, { value: string }>[];
  });

const qid = (uri: string) => uri.replace('http://www.wikidata.org/entity/', '');

async function loadWikidata(): Promise<FC> {
  const base = await sparql(`SELECT ?item ?loc ?itemLabel ?itemDescription WHERE { ${BOX} SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`);
  const extra = await sparql(
    `SELECT ?item ?t ?img ?article ?her ?inc WHERE { ${BOX} OPTIONAL { ?item wdt:P31 ?t } OPTIONAL { ?item wdt:P18 ?img } OPTIONAL { ?item wdt:P1435 ?her } OPTIONAL { ?item wdt:P571 ?inc } OPTIONAL { ?article schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> } }`,
  );
  const info = new Map<string, { types: Set<string>; img?: string; article?: string; her: Set<string>; inc?: string }>();
  for (const b of extra) {
    const id = qid(b.item.value);
    let x = info.get(id);
    if (!x) info.set(id, (x = { types: new Set(), her: new Set() }));
    if (b.t) x.types.add(qid(b.t.value));
    if (b.img && !x.img) x.img = b.img.value;
    if (b.article && !x.article) x.article = b.article.value;
    if (b.her) x.her.add(qid(b.her.value));
    if (b.inc && !x.inc) x.inc = b.inc.value;
  }
  const ids = new Set<string>();
  for (const x of info.values()) for (const t of [...x.types, ...x.her]) ids.add(t);
  const labels = new Map<string, string>();
  const list = [...ids];
  for (let i = 0; i < list.length; i += 300) {
    const rows = await sparql(`SELECT ?x ?l WHERE { VALUES ?x { ${list.slice(i, i + 300).map((q) => `wd:${q}`).join(' ')} } ?x rdfs:label ?l FILTER(LANG(?l) = "en") }`);
    for (const r of rows) labels.set(qid(r.x.value), r.l.value);
  }
  const seen = new Set<string>();
  const features: Feature[] = [];
  for (const b of base) {
    const id = qid(b.item.value);
    if (seen.has(id)) continue;
    const m = /Point\(([-\d.eE]+) ([-\d.eE]+)\)/.exec(b.loc?.value ?? '');
    if (!m) continue;
    seen.add(id);
    const x = info.get(id);
    const label = b.itemLabel?.value;
    const types = x ? [...x.types].map((t) => labels.get(t) ?? t) : [];
    const img = x?.img ? `${x.img.replace(/^http:/, 'https:')}?width=400` : null;
    features.push({
      type: 'Feature',
      id,
      geometry: { type: 'Point', coordinates: [Number(m[1]), Number(m[2])] },
      properties: {
        title: label && label !== id ? label : `Wikidata ${id}`,
        description: b.itemDescription?.value ?? null,
        type: types[0] ?? null,
        types: types.slice(0, 5).join('; ') || null,
        heritage: x?.her.size ? [...x.her].map((h) => labels.get(h) ?? h).join('; ') : null,
        inception: x?.inc ? x.inc.slice(0, 10).replace(/^\+/, '') : null,
        image: img,
        wikipedia: x?.article ?? null,
        wikidata: `https://www.wikidata.org/wiki/${id}`,
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

const fields = [
  { name: 'description' },
  { name: 'type' },
  { name: 'types' },
  { name: 'heritage' },
  { name: 'inception' },
  { name: 'image', type: 'url' },
  { name: 'wikipedia', type: 'url' },
  { name: 'wikidata', type: 'url' },
];

export const wikidataLayers: IntelLayer[] = [
  {
    entry: {
      id: 'intel:wikidata',
      provider: 'intel',
      source: 'Wikidata',
      title: 'Wikidata places and entities — Brisbane',
      description:
        'Every Wikidata item with coordinates inside the Brisbane area: landmarks, heritage places, buildings, schools, parks, stations, suburbs, companies and more, with description, type, image and Wikipedia link. Refreshed daily from the Wikidata Query Service.',
      theme: 'Points of Interest',
      kind: 'static-geo',
      geometry: 'point',
      dataUrl: '/api/intel/geo/wikidata',
      recordsUrl: '/api/intel/records/wikidata',
      featureCount: getCount('wikidata'),
      color: '#9333ea',
      fields,
      sourceUrl: 'https://query.wikidata.org/',
      tags: ['wikidata', 'wikipedia', 'landmarks', 'knowledge graph'],
    },
    geo: loadWikidata,
  },
  {
    entry: {
      id: 'intel:wikidata-heritage',
      provider: 'intel',
      source: 'Wikidata',
      title: 'Heritage-listed places (Wikidata) — Brisbane',
      description:
        'Wikidata items in the Brisbane area with a heritage designation (Queensland Heritage Register, local heritage, Commonwealth/National Heritage List), with image and Wikipedia link where available.',
      theme: 'Property and Planning',
      kind: 'static-geo',
      geometry: 'point',
      dataUrl: '/api/intel/geo/wikidata-heritage',
      recordsUrl: '/api/intel/records/wikidata-heritage',
      featureCount: getCount('wikidata-heritage'),
      color: '#a16207',
      fields,
      sourceUrl: 'https://query.wikidata.org/',
      tags: ['wikidata', 'heritage'],
    },
    geo: async () => {
      const all = await cachedJson<FC>(geoCache, 'layer:wikidata');
      return { type: 'FeatureCollection', features: all.features.filter((f) => f.properties.heritage) };
    },
  },
];
