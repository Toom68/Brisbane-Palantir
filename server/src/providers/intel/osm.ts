// Extended OpenStreetMap coverage via Overpass (one layer per category; serialised, polite queries; cached daily on disk).
// Categories already provided by the 'qld' provider (hospitals, clinics, pharmacies, police/fire/ambulance, AEDs, CCTV,
// speed cameras, courthouses, prisons, military, embassies, EV/fuel, telecom, power, water works, helipads, emergency
// assembly, places of worship) are intentionally excluded.
import type { LayerEntry } from '../../../../shared/types.ts';
import { type FC, type Feature, type Geometry, type IntelLayer, BRISBANE, SerialQueue, UA, colorFor, getCount, round6 } from './util.ts';

interface Cat {
  slug: string;
  title: string;
  theme: string;
  q: string[];
  geom?: 'line' | 'polygon'; // default: points (centroids)
  desc: string;
  label: string; // fallback feature title
  color?: string;
}

const CATS: Cat[] = [
  { slug: 'schools', title: 'Schools and kindergartens', theme: 'Education', q: ['nwr["amenity"~"^(school|kindergarten)$"]'], desc: 'Primary and secondary schools and kindergartens.', label: 'School', color: '#2563eb' },
  { slug: 'universities-colleges', title: 'Universities, TAFEs and colleges', theme: 'Education', q: ['nwr["amenity"~"^(university|college)$"]'], desc: 'University campuses, TAFE and college sites.', label: 'Campus', color: '#1d4ed8' },
  { slug: 'childcare', title: 'Childcare centres', theme: 'Education', q: ['nwr["amenity"="childcare"]'], desc: 'Childcare and early learning centres.', label: 'Childcare' },
  { slug: 'libraries-community', title: 'Libraries and community centres', theme: 'Community and Safety', q: ['nwr["amenity"~"^(library|community_centre|social_centre)$"]'], desc: 'Public libraries, community and neighbourhood centres.', label: 'Community facility' },
  { slug: 'aged-care-social', title: 'Aged care and social facilities', theme: 'Health', q: ['nwr["amenity"~"^(nursing_home|social_facility)$"]'], desc: 'Nursing homes, aged care, shelters and other social facilities.', label: 'Social facility' },
  { slug: 'dentists-allied-health', title: 'Dentists and allied health', theme: 'Health', q: ['nwr["amenity"="dentist"]', 'nwr["healthcare"~"^(dentist|physiotherapist|optometrist|psychotherapist|podiatrist|chiropractor|audiologist|counselling|laboratory|blood_donation|rehabilitation|alternative|centre)$"]'], desc: 'Dentists, physiotherapists, optometrists, pathology labs, blood donation and other allied health providers.', label: 'Health provider' },
  { slug: 'veterinary', title: 'Veterinary clinics', theme: 'Health', q: ['nwr["amenity"="veterinary"]'], desc: 'Veterinary clinics and animal hospitals.', label: 'Vet' },
  { slug: 'supermarkets', title: 'Supermarkets and convenience stores', theme: 'Economy', q: ['nwr["shop"~"^(supermarket|convenience|greengrocer|butcher|bakery)$"]'], desc: 'Supermarkets, convenience stores, greengrocers, butchers and bakeries.', label: 'Food shop', color: '#16a34a' },
  { slug: 'shopping-centres', title: 'Shopping centres and department stores', theme: 'Economy', q: ['nwr["shop"~"^(mall|department_store|wholesale)$"]'], desc: 'Shopping centres, malls, department stores and wholesale outlets.', label: 'Shopping centre' },
  { slug: 'hardware-trade', title: 'Hardware, trade and building supplies', theme: 'Economy', q: ['nwr["shop"~"^(hardware|doityourself|trade|building_materials|electrical)$"]'], desc: 'Hardware, DIY, trade and building supply stores.', label: 'Hardware store' },
  { slug: 'car-sales-services', title: 'Car dealers and mechanics', theme: 'Economy', q: ['nwr["shop"~"^(car|car_repair|tyres|car_parts|motorcycle)$"]', 'nwr["amenity"="car_wash"]'], desc: 'Car and motorcycle dealers, mechanics, tyre shops, parts and car washes.', label: 'Car business' },
  { slug: 'restaurants', title: 'Restaurants', theme: 'Points of Interest', q: ['nwr["amenity"="restaurant"]'], desc: 'Restaurants.', label: 'Restaurant', color: '#ea580c' },
  { slug: 'cafes', title: 'Cafes', theme: 'Points of Interest', q: ['nwr["amenity"~"^(cafe|ice_cream)$"]'], desc: 'Cafes, coffee shops and ice-cream parlours.', label: 'Cafe', color: '#a16207' },
  { slug: 'fast-food', title: 'Fast food and takeaway', theme: 'Points of Interest', q: ['nwr["amenity"~"^(fast_food|food_court)$"]'], desc: 'Fast food outlets, takeaways and food courts.', label: 'Fast food' },
  { slug: 'pubs-bars-nightlife', title: 'Pubs, bars and nightlife', theme: 'Points of Interest', q: ['nwr["amenity"~"^(pub|bar|nightclub|biergarten|casino|stripclub|gambling)$"]'], desc: 'Pubs, bars, nightclubs, beer gardens, casinos and gambling venues.', label: 'Venue', color: '#db2777' },
  { slug: 'entertainment-arts', title: 'Cinemas, theatres and arts venues', theme: 'Points of Interest', q: ['nwr["amenity"~"^(cinema|theatre|arts_centre|events_venue|conference_centre|exhibition_centre|music_venue)$"]'], desc: 'Cinemas, theatres, arts centres, concert, events and conference venues.', label: 'Venue' },
  { slug: 'tourism-attractions', title: 'Attractions, museums and viewpoints', theme: 'Points of Interest', q: ['nwr["tourism"~"^(attraction|museum|gallery|viewpoint|zoo|aquarium|theme_park|information)$"]["tourism"!="information"]', 'nwr["tourism"="information"]["information"="office"]'], desc: 'Tourist attractions, museums, galleries, lookouts, zoos, theme parks and visitor information centres.', label: 'Attraction', color: '#9333ea' },
  { slug: 'accommodation', title: 'Hotels and accommodation', theme: 'Points of Interest', q: ['nwr["tourism"~"^(hotel|motel|hostel|guest_house|apartment|caravan_site|camp_site|chalet)$"]'], desc: 'Hotels, motels, hostels, serviced apartments, caravan parks and campgrounds.', label: 'Accommodation' },
  { slug: 'sport-venues', title: 'Stadiums, sports centres and pools', theme: 'Points of Interest', q: ['nwr["leisure"~"^(stadium|sports_centre|swimming_pool|golf_course|ice_rink|track|sports_hall)$"]["access"!~"private"]'], desc: 'Stadiums, sports and aquatic centres, public pools, golf courses and race tracks (private pools excluded).', label: 'Sports venue' },
  { slug: 'gyms', title: 'Gyms and fitness centres', theme: 'Points of Interest', q: ['nwr["leisure"="fitness_centre"]'], desc: 'Gyms and fitness centres.', label: 'Gym' },
  { slug: 'playgrounds', title: 'Playgrounds', theme: 'Community and Safety', q: ['nwr["leisure"="playground"]'], desc: 'Playgrounds across Brisbane and neighbouring councils.', label: 'Playground' },
  { slug: 'banks-atms', title: 'Banks, ATMs and currency exchange', theme: 'Economy', q: ['nwr["amenity"~"^(bank|atm|bureau_de_change|money_transfer)$"]'], desc: 'Bank branches, ATMs, currency exchange and money transfer outlets.', label: 'Bank / ATM' },
  { slug: 'post-offices', title: 'Post offices and parcel lockers', theme: 'Government', q: ['nwr["amenity"~"^(post_office|parcel_locker)$"]'], desc: 'Australia Post offices, agencies and parcel lockers.', label: 'Post office' },
  { slug: 'government-offices', title: 'Government offices and town halls', theme: 'Government', q: ['nwr["office"="government"]', 'nwr["amenity"="townhall"]', 'nwr["government"]'], desc: 'Federal, state and local government offices, service centres and town halls.', label: 'Government office', color: '#4f46e5' },
  { slug: 'company-offices', title: 'Company and organisation offices', theme: 'Economy', q: ['nwr["office"~"^(company|corporate|it|telecommunication|insurance|financial|lawyer|accountant|association|ngo|research|consulting|engineer|logistics|energy_supplier|union|political_party)$"]["name"]'], desc: 'Named company, professional, NGO, union and political party offices.', label: 'Office' },
  { slug: 'parking', title: 'Car parks', theme: 'Transport', q: ['nwr["amenity"="parking"]["access"!~"private|customers"]'], desc: 'Public car parks (surface and multi-storey), shown as centre points.', label: 'Car park' },
  { slug: 'bicycle-facilities', title: 'Bike parking, hire and repair', theme: 'Transport', q: ['nwr["amenity"~"^(bicycle_parking|bicycle_rental|bicycle_repair_station)$"]', 'nwr["shop"="bicycle"]'], desc: 'Bicycle racks, hire/share docks, repair stations and bike shops.', label: 'Bike facility' },
  { slug: 'car-rental-sharing', title: 'Car rental, sharing and taxi ranks', theme: 'Transport', q: ['nwr["amenity"~"^(car_rental|car_sharing|taxi|motorcycle_parking)$"]'], desc: 'Car rental, car-share bays, taxi ranks and motorcycle parking.', label: 'Car rental / taxi' },
  { slug: 'toilets-water', title: 'Public toilets and drinking water', theme: 'Community and Safety', q: ['nwr["amenity"~"^(toilets|drinking_water|shower|water_point)$"]'], desc: 'Public toilets, bubblers, drinking water refill points and showers.', label: 'Toilet / water' },
  { slug: 'aerodromes', title: 'Airports and aerodromes', theme: 'Transport', q: ['nwr["aeroway"~"^(aerodrome|terminal|airstrip)$"]'], geom: 'polygon', desc: 'Airports, aerodromes, airstrips and terminal buildings (Brisbane Airport, Archerfield, Redcliffe…).', label: 'Aerodrome' },
  { slug: 'runways', title: 'Runways and taxiways', theme: 'Transport', q: ['way["aeroway"~"^(runway|taxiway)$"]'], geom: 'line', desc: 'Airport runways and taxiways.', label: 'Runway' },
  { slug: 'marine', title: 'Marinas, boat ramps and jetties', theme: 'Transport', q: ['nwr["leisure"~"^(marina|slipway)$"]', 'nwr["man_made"~"^(pier|jetty)$"]', 'nwr["amenity"~"^(ferry_terminal|boat_rental)$"]', 'nwr["waterway"="boatyard"]'], desc: 'Marinas, boat ramps (slipways), piers, jetties, ferry terminals, boat hire and boatyards.', label: 'Marine facility', color: '#0891b2' },
  { slug: 'lighthouses-beacons', title: 'Lighthouses and navigation beacons', theme: 'Transport', q: ['nwr["man_made"="lighthouse"]', 'node["seamark:type"~"^(light_major|light_minor|beacon_lateral|beacon_cardinal|buoy_lateral|buoy_cardinal|beacon_special_purpose)$"]'], desc: 'Lighthouses, navigation lights, beacons and buoys in Moreton Bay and the Brisbane River.', label: 'Navigation aid' },
  { slug: 'bridges', title: 'Bridges (named)', theme: 'Transport', q: ['way["bridge"]["name"]["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|cycleway|footway|path|pedestrian)$"]', 'way["bridge"]["name"]["railway"~"^(rail|light_rail|subway)$"]', 'way["man_made"="bridge"]'], geom: 'line', desc: 'Named road, rail and pedestrian bridges and bridge outlines.', label: 'Bridge' },
  { slug: 'tunnels', title: 'Tunnels', theme: 'Transport', q: ['way["tunnel"~"^(yes|building_passage|culvert)$"]["highway"~"^(motorway|trunk|primary|secondary|tertiary|busway)$"]', 'way["tunnel"="yes"]["railway"~"^(rail|subway|light_rail)$"]', 'way["highway"="busway"]["tunnel"]'], geom: 'line', desc: 'Road, busway and rail tunnels (Clem7, Legacy Way, Airport Link, Cross River Rail…).', label: 'Tunnel' },
  { slug: 'level-crossings-signals', title: 'Level crossings and traffic signals', theme: 'Transport', q: ['node["railway"~"^(level_crossing|crossing)$"]', 'node["highway"="traffic_signals"]'], desc: 'Railway level crossings and signalised intersections.', label: 'Crossing / signal' },
  { slug: 'tall-buildings', title: 'Tall buildings (with heights, for 3D)', theme: 'Property and Planning', q: ['way["building"]["height"~"^([2-9][0-9]|[1-9][0-9]{2})(\\\\.[0-9]+)?( ?m)?$"]', 'way["building"]["building:levels"~"^([6-9]|[1-9][0-9])$"]', 'relation["building"]["height"~"^([2-9][0-9]|[1-9][0-9]{2})"]'], geom: 'polygon', desc: 'Buildings at least ~20 m tall or 6+ storeys, with height and levels (render_height in metres) for 3D extrusion.', label: 'Building', color: '#64748b' },
  { slug: 'construction', title: 'Construction sites', theme: 'Property and Planning', q: ['nwr["landuse"="construction"]', 'nwr["building"="construction"]', 'way["highway"="construction"]["name"]'], geom: 'polygon', desc: 'Active construction sites, buildings under construction and roads under construction.', label: 'Construction', color: '#f59e0b' },
  { slug: 'cranes', title: 'Cranes', theme: 'Property and Planning', q: ['nwr["man_made"="crane"]'], desc: 'Tower, gantry and port cranes mapped in OpenStreetMap.', label: 'Crane' },
  { slug: 'industrial-landuse', title: 'Industrial land', theme: 'Economy', q: ['way["landuse"="industrial"]', 'relation["landuse"="industrial"]'], geom: 'polygon', desc: 'Industrial land use areas (Port of Brisbane, Eagle Farm, Rocklea, Wacol…).', label: 'Industrial area', color: '#78716c' },
  { slug: 'commercial-retail-landuse', title: 'Commercial and retail land', theme: 'Economy', q: ['way["landuse"~"^(commercial|retail)$"]', 'relation["landuse"~"^(commercial|retail)$"]'], geom: 'polygon', desc: 'Commercial and retail land use areas.', label: 'Commercial area' },
  { slug: 'industrial-structures', title: 'Tanks, silos, chimneys and towers', theme: 'Infrastructure', q: ['nwr["man_made"~"^(storage_tank|silo|chimney|gasometer|kiln|works)$"]', 'nwr["man_made"="tower"]["tower:type"!~"communication"]'], desc: 'Storage tanks, silos, chimneys, works and non-communication towers (industrial structures).', label: 'Structure' },
  { slug: 'dams-weirs', title: 'Dams, weirs and locks', theme: 'Infrastructure', q: ['nwr["waterway"~"^(dam|weir|lock_gate|sluice_gate)$"]', 'nwr["man_made"~"^(dyke|breakwater|groyne)$"]'], geom: 'line', desc: 'Dams, weirs, lock and sluice gates, levees, breakwaters and groynes.', label: 'Water structure' },
  { slug: 'pipelines', title: 'Pipelines', theme: 'Infrastructure', q: ['way["man_made"="pipeline"]'], geom: 'line', desc: 'Mapped water, gas, fuel and sewer pipelines.', label: 'Pipeline' },
  { slug: 'waste-recycling', title: 'Waste and recycling facilities', theme: 'Infrastructure', q: ['nwr["amenity"~"^(recycling|waste_transfer_station|waste_disposal)$"]["recycling_type"!="container"]', 'nwr["landuse"="landfill"]'], desc: 'Recycling centres, waste transfer stations, landfills and container deposit points.', label: 'Waste facility' },
  { slug: 'places', title: 'Named places (suburbs, localities, islands)', theme: 'Boundaries', q: ['node["place"~"^(city|town|suburb|quarter|neighbourhood|village|hamlet|locality|island|islet)$"]["name"]'], desc: 'Named places: suburbs, neighbourhoods, localities, islands and settlements.', label: 'Place' },
  { slug: 'natural-features', title: 'Peaks, beaches and natural features', theme: 'Environment', q: ['node["natural"~"^(peak|hill|saddle|cliff|cave_entrance|spring|bay|cape|beach)$"]', 'way["natural"="beach"]'], desc: 'Hills, peaks, beaches, bays, capes, springs and caves.', label: 'Natural feature' },
];

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
let preferred = 0; // index of the last mirror that answered
const queue = new SerialQueue();
const [W, S, E, N] = BRISBANE;

// One attempt per mirror, starting with the last one that worked; serialised so we never hold more than one slot.
async function overpass(query: string): Promise<any> {
  return queue.run(async () => {
    let last: unknown;
    for (let k = 0; k < OVERPASS.length; k++) {
      const i = (preferred + k) % OVERPASS.length;
      try {
        const res = await fetch(OVERPASS[i], {
          method: 'POST',
          body: new URLSearchParams({ data: query }),
          headers: { 'user-agent': UA, accept: 'application/json' },
          signal: AbortSignal.timeout(130000),
        });
        if (!res.ok) throw new Error(`Overpass ${new URL(OVERPASS[i]).host} HTTP ${res.status}`);
        const j: any = await res.json();
        if (j.remark && /runtime error|timed out|out of memory/i.test(j.remark)) throw new Error(`Overpass: ${j.remark}`);
        preferred = i;
        return j;
      } catch (err) {
        last = err;
      }
    }
    throw last;
  });
}

const ring = (g: { lat: number; lon: number }[]) => g.map((p) => [round6(p.lon), round6(p.lat)]);
const closed = (r: number[][]) => r.length > 3 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1];

function geomOf(el: any, want: Cat['geom']): Geometry {
  if (el.type === 'node') return { type: 'Point', coordinates: [round6(el.lon), round6(el.lat)] };
  if (!want) {
    const c = el.center ?? (el.bounds ? { lat: (el.bounds.minlat + el.bounds.maxlat) / 2, lon: (el.bounds.minlon + el.bounds.maxlon) / 2 } : null);
    return c ? { type: 'Point', coordinates: [round6(c.lon), round6(c.lat)] } : null;
  }
  if (el.type === 'way' && el.geometry) {
    const r = ring(el.geometry);
    return want === 'polygon' && closed(r) ? { type: 'Polygon', coordinates: [r] } : r.length > 1 ? { type: 'LineString', coordinates: r } : null;
  }
  if (el.type === 'relation' && el.members) {
    const outers = el.members.filter((m: any) => m.geometry && (m.role === 'outer' || m.role === '')).map((m: any) => ring(m.geometry));
    const polys = outers.filter(closed).map((r: number[][]) => [r]);
    if (want === 'polygon' && polys.length) return polys.length === 1 ? { type: 'Polygon', coordinates: polys[0] } : { type: 'MultiPolygon', coordinates: polys };
    const lines = outers.filter((r: number[][]) => r.length > 1);
    return lines.length ? { type: 'MultiLineString', coordinates: lines } : null;
  }
  return null;
}

const KEEP = ['amenity', 'shop', 'tourism', 'leisure', 'office', 'healthcare', 'man_made', 'aeroway', 'landuse', 'waterway', 'natural', 'place', 'building', 'railway', 'highway', 'emergency', 'government'];
function propsOf(t: Record<string, string>, cat: Cat, el: any) {
  const kind = KEEP.map((k) => t[k]).find((v) => v && v !== 'yes') ?? null;
  const addr = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
  const suburb = t['addr:suburb'] ?? t['addr:city'] ?? null;
  const commons = t.wikimedia_commons?.startsWith('File:') ? `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(t.wikimedia_commons.slice(5))}?width=400` : null;
  const p: Record<string, unknown> = {
    title: t.name ?? t.brand ?? t.operator ?? t.ref ?? (kind ? `${cat.label} (${kind.replace(/_/g, ' ')})` : cat.label),
    kind,
    name: t.name ?? null,
    brand: t.brand ?? null,
    operator: t.operator ?? null,
    address: addr ? `${addr}${suburb ? `, ${suburb}` : ''}` : suburb,
    opening_hours: t.opening_hours ?? null,
    phone: t.phone ?? t['contact:phone'] ?? null,
    website: t.website ?? t['contact:website'] ?? null,
    wheelchair: t.wheelchair ?? null,
    image: t.image?.startsWith('http') ? t.image : commons,
    wikipedia: t.wikipedia ? `https://${t.wikipedia.split(':')[0]}.wikipedia.org/wiki/${encodeURIComponent(t.wikipedia.split(':').slice(1).join(':'))}` : null,
    wikidata: t.wikidata ?? null,
    osm: `https://www.openstreetmap.org/${el.type}/${el.id}`,
  };
  if (cat.slug === 'tall-buildings' || cat.slug === 'construction') {
    const h = parseFloat(t.height ?? '');
    const lv = parseFloat(t['building:levels'] ?? '');
    p.height = Number.isFinite(h) ? h : null;
    p.levels = Number.isFinite(lv) ? lv : null;
    p.render_height = Number.isFinite(h) ? h : Number.isFinite(lv) ? Math.round(lv * 3.2) : null;
    p.min_height = parseFloat(t.min_height ?? '') || 0;
  }
  if (cat.slug === 'places') p.population = t.population ? Number(t.population) || null : null;
  if (t.ele) p.elevation_m = Number(t.ele) || null;
  for (const k of Object.keys(p)) if (p[k] === null) delete p[k];
  return p;
}

async function loadCat(cat: Cat): Promise<FC> {
  const bbox = `(${S},${W},${N},${E})`;
  const q = `[out:json][timeout:110][maxsize:268435456];(${cat.q.map((x) => `${x}${bbox};`).join('')});out ${cat.geom ? 'geom' : 'center'} tags qt;`;
  const j = await overpass(q);
  const features: Feature[] = [];
  for (const el of j.elements ?? []) {
    if (!el.tags) continue;
    const g = geomOf(el, cat.geom);
    if (!g) continue;
    features.push({ type: 'Feature', id: `${el.type}/${el.id}`, geometry: g, properties: propsOf(el.tags, cat, el) });
  }
  return { type: 'FeatureCollection', features, attribution: '© OpenStreetMap contributors (ODbL)' };
}

export const osmLayers: IntelLayer[] = CATS.map((c) => {
  const slug = `osm-${c.slug}`;
  const entry: LayerEntry = {
    id: `intel:${slug}`,
    provider: 'intel',
    source: 'OpenStreetMap contributors',
    title: `${c.title} (OSM)`,
    description: `${c.desc} Community-mapped in OpenStreetMap within the Brisbane area; refreshed daily via Overpass. © OpenStreetMap contributors (ODbL).`,
    theme: c.theme,
    kind: 'static-geo',
    geometry: c.geom ?? 'point',
    dataUrl: `/api/intel/geo/${slug}`,
    recordsUrl: `/api/intel/records/${slug}`,
    featureCount: getCount(slug),
    color: c.color ?? colorFor(slug),
    fields: [{ name: 'kind' }, { name: 'name' }, { name: 'brand' }, { name: 'operator' }, { name: 'address' }, { name: 'opening_hours' }, { name: 'website', type: 'url' }, { name: 'osm', type: 'url' }],
    sourceUrl: 'https://www.openstreetmap.org/',
    tags: ['OpenStreetMap', c.label.toLowerCase()],
  };
  return { entry, geo: () => loadCat(c) };
});
