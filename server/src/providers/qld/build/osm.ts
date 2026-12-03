// OpenStreetMap (Overpass) curated layers clipped to Greater Brisbane (fetched by fetchers.ts:overpass).
import type { QldLayer } from '../types.ts';

type Q = { slug: string; title: string; theme: string; q: string[]; lines?: boolean; desc: string; color?: string };
const OSM: Q[] = [
  { slug: 'osm-hospitals', title: 'Hospitals (OSM)', theme: 'Health', q: ['nwr["amenity"="hospital"]'], desc: 'Hospitals mapped in OpenStreetMap.', color: '#e11d48' },
  { slug: 'osm-clinics-doctors', title: 'Clinics and GPs (OSM)', theme: 'Health', q: ['nwr["amenity"~"^(clinic|doctors)$"]'], desc: 'Medical clinics and general practitioners mapped in OpenStreetMap.' },
  { slug: 'osm-pharmacies', title: 'Pharmacies (OSM)', theme: 'Health', q: ['nwr["amenity"="pharmacy"]'], desc: 'Pharmacies and chemists mapped in OpenStreetMap.' },
  { slug: 'osm-police', title: 'Police stations (OSM)', theme: 'Community and Safety', q: ['nwr["amenity"="police"]'], desc: 'Police stations mapped in OpenStreetMap.', color: '#1d4ed8' },
  { slug: 'osm-fire-stations', title: 'Fire stations (OSM)', theme: 'Community and Safety', q: ['nwr["amenity"="fire_station"]'], desc: 'Fire and rescue stations mapped in OpenStreetMap.', color: '#dc2626' },
  { slug: 'osm-ambulance-stations', title: 'Ambulance stations (OSM)', theme: 'Community and Safety', q: ['nwr["emergency"="ambulance_station"]'], desc: 'Ambulance stations mapped in OpenStreetMap.' },
  { slug: 'osm-defibrillators', title: 'Defibrillators (AED) (OSM)', theme: 'Community and Safety', q: ['node["emergency"="defibrillator"]'], desc: 'Publicly accessible automated external defibrillators mapped in OpenStreetMap.' },
  { slug: 'osm-surveillance-cameras', title: 'Surveillance / CCTV cameras (OSM)', theme: 'Community and Safety', q: ['nwr["man_made"="surveillance"]'], desc: 'CCTV and surveillance cameras mapped in OpenStreetMap (incomplete; community mapped).', color: '#7c3aed' },
  { slug: 'osm-speed-red-light-cameras', title: 'Speed and red-light cameras (OSM)', theme: 'Transport', q: ['node["highway"="speed_camera"]', 'node["enforcement"]', 'relation["enforcement"]'], desc: 'Speed and red light enforcement cameras mapped in OpenStreetMap.' },
  { slug: 'osm-courthouses', title: 'Courthouses (OSM)', theme: 'Community and Safety', q: ['nwr["amenity"="courthouse"]'], desc: 'Courthouses mapped in OpenStreetMap.' },
  { slug: 'osm-prisons', title: 'Prisons and detention centres (OSM)', theme: 'Community and Safety', q: ['nwr["amenity"="prison"]'], desc: 'Correctional and detention facilities mapped in OpenStreetMap.' },
  { slug: 'osm-military', title: 'Military sites (OSM)', theme: 'Government', q: ['nwr["landuse"="military"]', 'nwr["military"]'], desc: 'Military land, barracks and installations mapped in OpenStreetMap.' },
  { slug: 'osm-embassies-consulates', title: 'Consulates and diplomatic offices (OSM)', theme: 'Government', q: ['nwr["office"="diplomatic"]', 'nwr["amenity"="embassy"]'], desc: 'Consulates and diplomatic offices mapped in OpenStreetMap.' },
  { slug: 'osm-ev-chargers', title: 'EV charging stations (OSM)', theme: 'Infrastructure', q: ['nwr["amenity"="charging_station"]'], desc: 'Electric vehicle charging stations mapped in OpenStreetMap.', color: '#16a34a' },
  { slug: 'osm-fuel-stations', title: 'Fuel stations (OSM)', theme: 'Infrastructure', q: ['nwr["amenity"="fuel"]'], desc: 'Petrol/fuel stations mapped in OpenStreetMap.', color: '#ea580c' },
  { slug: 'osm-telecom-masts-towers', title: 'Telecommunication masts and towers (OSM)', theme: 'Infrastructure', q: ['nwr["man_made"~"^(mast|tower)$"]["tower:type"~"communication"]', 'nwr["man_made"="mast"]', 'nwr["communication:mobile_phone"="yes"]'], desc: 'Communication masts, towers and mobile phone sites mapped in OpenStreetMap.' },
  { slug: 'osm-telephone-exchanges-data-centres', title: 'Telephone exchanges and data centres (OSM)', theme: 'Infrastructure', q: ['nwr["telecom"~"^(exchange|data_center)$"]', 'nwr["building"="data_center"]'], desc: 'Telephone exchanges and data centres mapped in OpenStreetMap.' },
  { slug: 'osm-power-substations', title: 'Power substations (OSM)', theme: 'Infrastructure', q: ['nwr["power"="substation"]'], desc: 'Electricity substations mapped in OpenStreetMap.', color: '#facc15' },
  { slug: 'osm-power-lines', title: 'Power transmission lines (OSM)', theme: 'Infrastructure', q: ['way["power"~"^(line|minor_line|cable)$"]'], lines: true, desc: 'Overhead and underground power lines mapped in OpenStreetMap.', color: '#f59e0b' },
  { slug: 'osm-power-plants', title: 'Power plants and generators (OSM)', theme: 'Infrastructure', q: ['nwr["power"="plant"]', 'nwr["power"="generator"]["generator:source"!="solar"]'], desc: 'Power stations and non-solar generators mapped in OpenStreetMap.' },
  { slug: 'osm-water-towers-reservoirs', title: 'Water towers and reservoirs (OSM)', theme: 'Infrastructure', q: ['nwr["man_made"~"^(water_tower|reservoir_covered|water_works|wastewater_plant)$"]'], desc: 'Water towers, covered reservoirs, water and wastewater treatment works mapped in OpenStreetMap.' },
  { slug: 'osm-helipads', title: 'Helipads and heliports (OSM)', theme: 'Transport', q: ['nwr["aeroway"~"^(helipad|heliport)$"]'], desc: 'Helipads and heliports mapped in OpenStreetMap.' },
  { slug: 'osm-emergency-assembly-shelters', title: 'Emergency assembly points and evacuation centres (OSM)', theme: 'Community and Safety', q: ['nwr["emergency"~"^(assembly_point|evacuation_centre|siren)$"]', 'nwr["social_facility"="shelter"]'], desc: 'Emergency assembly points, evacuation centres and sirens mapped in OpenStreetMap.' },
  { slug: 'osm-places-of-worship', title: 'Places of worship (OSM)', theme: 'History and Culture', q: ['nwr["amenity"="place_of_worship"]'], desc: 'Churches, mosques, temples and other places of worship mapped in OpenStreetMap.' },
];

// Catalog entries need no network: data is fetched lazily (serialised Overpass calls) by the qld-geo cache.
// featureCount/fields/updated are carried over from the previous catalog (the geo loader keeps them current).
export function osmLayers(prev: Map<string, QldLayer>): QldLayer[] {
  return OSM.map((q) => {
    const id = `qld:${q.slug}`;
    const old = prev.get(id);
    return {
      id, provider: 'qld', source: 'OpenStreetMap contributors', title: q.title, description: `${q.desc} Data © OpenStreetMap contributors (ODbL).`,
      theme: q.theme, kind: 'static-geo', geometry: q.lines ? 'line' : 'point', featureCount: old?.featureCount, dataUrl: `/api/qld/geo/${q.slug}`,
      color: q.color, fields: old?.fields, sourceUrl: 'https://www.openstreetmap.org/copyright', updated: old?.updated, tags: ['openstreetmap'],
      _geo: { type: 'osm', q: q.q, lines: q.lines },
    };
  });
}
