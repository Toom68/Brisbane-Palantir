// "What is here": point dossier (GET /api/fusion/place) and area-of-interest analysis (POST /api/fusion/area).
import type { AreaReport, EntityLink, EntityRef, Severity } from '../../../../shared/types.ts';
import { type BBox, type MultiPoly, areaKm2, bboxOf, bboxPoly, dist, fmtDist, inBox, inMulti, overlapFraction, round6, roundGeom } from './geo.ts';
import { G, assetLabel, assetRef, nearestSuburb, stopRef, suburbRef, wikiRef } from './gazetteer.ts';
import { type Metric, assetCounts, dedupeLinks, fmtN, locatedIn, nearLinks, nearestAddress, overlaysAt } from './context.ts';
import { queryEvents, sevRank } from './events.ts';
import type { FDossier } from './dossier.ts';
import { L, liveRef, transitState, vehicleGrid, vehicleRef } from './live.ts';

const nowS = () => Math.floor(Date.now() / 1000);

export async function placeDossier(lon: number, lat: number, radius = 400): Promise<FDossier> {
  radius = Math.max(50, Math.min(radius, 5000));
  const sub = nearestSuburb(lon, lat);
  const inBcc = !!sub?.bcc || !!G.suburbs.find((s) => s.bcc && inBox(lon, lat, s.bbox) && inMulti(lon, lat, s.poly));
  const [addr, overlays] = await Promise.all([inBcc ? nearestAddress(lon, lat).catch(() => null) : null, inBcc ? overlaysAt(lon, lat) : []]);
  const links: EntityLink[] = [
    ...locatedIn(lon, lat),
    ...nearLinks(lon, lat, { stops: radius, vehicles: radius, cameras: Math.max(radius * 3, 1500), incidents: Math.max(radius * 2, 1000), outages: radius, fires: 5000, stations: 3000, assets: radius * 2, wiki: radius, limit: 6 }),
  ];
  const stops = G.stopGrid.near(lon, lat, radius);
  const vehicles = vehicleGrid().near(lon, lat, radius);
  const title = addr && addr.distanceM < 40 ? addr.address : sub ? `${sub.name} (${round6(lat).toFixed(4)}, ${round6(lon).toFixed(4)})` : `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
  const ent: EntityRef = { type: 'place', id: `${round6(lon)},${round6(lat)}`, title, subtitle: [addr && addr.distanceM >= 40 ? `near ${addr.address}` : null, sub?.name].filter(Boolean).join(' · ') || 'Map location', lon, lat };
  const ov = overlays.filter((o) => o.value);
  const flood = ov.filter((o) => o.label.startsWith('Flood'));
  const bush = ov.find((o) => o.label === 'Bushfire');
  const zoning = overlays.find((o) => o.label === 'Zoning');
  const events = queryEvents({ near: { lon, lat, m: Math.max(radius * 2.5, 1000) }, sort: 'time', limit: 25 });
  const properties: Record<string, unknown> = {
    Location: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    Suburb: sub?.name,
    'Nearest address': addr ? `${addr.address} (${fmtDist(addr.distanceM)})` : undefined,
    'Property description': addr?.props.property_description || undefined,
    Ward: addr?.props.ward_name || undefined,
    Zoning: zoning?.value ?? (zoning?.error ? 'unavailable' : inBcc ? 'none' : undefined),
    'Flood overlay': inBcc ? (flood.length ? flood.map((o) => `${o.label.replace('Flood — ', '')}: ${o.value}`).join('; ') : 'not in a flood planning area') : undefined,
    'Bushfire overlay': inBcc ? bush?.value ?? 'none' : undefined,
    'Heritage overlay': ov.find((o) => o.label.startsWith('Heritage'))?.value || undefined,
  };
  for (const k of Object.keys(properties)) if (properties[k] === undefined) delete properties[k];
  const metrics: Metric[] = [
    { label: `Stops within ${fmtDist(radius)}`, value: stops.length },
    { label: 'Vehicles nearby', value: vehicles.length },
    { label: 'Incidents within 1 km', value: L.grid.near(lon, lat, 1000).filter((x) => x.item.type === 'incident').length },
    { label: 'Flood overlays', value: flood.length, severity: flood.length ? 'low' : 'info' },
    { label: 'Events nearby', value: events.length, severity: events.reduce<Severity>((a, e) => (sevRank(e.severity) > sevRank(a) ? e.severity : a), 'info') },
  ];
  const sections: FDossier['sections'] = [];
  if (overlays.length) sections.push({ title: 'City Plan 2014 overlays at this point', rows: overlays.map((o) => ({ label: o.label, value: o.value ?? (o.error ? 'unavailable' : '—') })) });
  sections.push({ title: `Within ${fmtDist(radius)}`, rows: [
    { label: 'Stops', value: stops.length }, { label: 'Vehicles', value: vehicles.length },
    ...Object.entries(countBy(G.assetGrid.near(lon, lat, radius * 2).map((x) => assetLabel(x.item.kind)))).map(([label, value]) => ({ label: `${label} (${fmtDist(radius * 2)})`, value })),
    { label: 'Wikidata places', value: G.wikiGrid.near(lon, lat, radius).length },
  ] });
  return { entity: ent, properties, metrics, links: dedupeLinks(links, 100), events, sections, geometry: { type: 'Point', coordinates: [lon, lat] }, updated: nowS() };
}
const countBy = (xs: string[]) => xs.reduce<Record<string, number>>((a, x) => ((a[x] = (a[x] ?? 0) + 1), a), {});

// ---------------------------------------------------------------- AOI
const MAX_AREA_KM2 = 5000;
export function areaReport(body: { polygon?: number[][]; bbox?: number[] }): AreaReport {
  let poly: MultiPoly;
  if (Array.isArray(body?.bbox) && body.bbox.length === 4 && body.bbox.every(Number.isFinite) && body.bbox[0] < body.bbox[2] && body.bbox[1] < body.bbox[3]) poly = bboxPoly(body.bbox as BBox);
  else if (Array.isArray(body?.polygon) && body.polygon.length >= 3 && body.polygon.every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))) {
    const ring = body.polygon.map((p) => [p[0], p[1]] as [number, number]);
    if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) ring.push(ring[0]);
    poly = [[ring]];
  } else throw new Error('body must be { polygon: [lon,lat][] } (≥ 3 points) or { bbox: [w,s,e,n] }');
  const box = bboxOf(poly)!;
  const area = areaKm2(poly);
  const huge = area > MAX_AREA_KM2;
  const inside = (x: number, y: number) => inBox(x, y, box) && inMulti(x, y, poly);
  // suburbs intersecting (+ population estimate by area overlap)
  const subs = G.suburbs.filter((s) => s.bbox[0] <= box[2] && s.bbox[2] >= box[0] && s.bbox[1] <= box[3] && s.bbox[3] >= box[1]);
  let pop = 0;
  const hit: { s: (typeof subs)[number]; frac: number }[] = [];
  for (const s of subs) {
    const frac = huge ? (inside(s.c[0], s.c[1]) ? 1 : 0) : overlapFraction(poly, box, s.poly, s.bbox, 12);
    if (frac > 0 || inMulti(box[0] / 2 + box[2] / 2, box[1] / 2 + box[3] / 2, s.poly)) {
      hit.push({ s, frac });
      if (s.urp) pop += s.urp * frac;
    }
  }
  hit.sort((a, b) => b.frac * (b.s.urp ?? 1) - a.frac * (a.s.urp ?? 1));
  // live + static entities inside
  const vehicles: (typeof transitState.vehicles)[number][] = [];
  vehicleGrid().inBox(box, (v) => { if (inside(v.lon, v.lat)) vehicles.push(v.f); });
  const live = L.ents.filter((e) => inside(e.lon, e.lat) || (e.type === 'outage' && e.bbox && e.bbox[0] <= box[2] && e.bbox[2] >= box[0] && e.bbox[1] <= box[3] && e.bbox[3] >= box[1] && inside((e.bbox[0] + e.bbox[2]) / 2, (e.bbox[1] + e.bbox[3]) / 2)));
  const stops = G.stops.filter((s) => inside(s.lon, s.lat));
  const assets = assetCounts(inside, box);
  const wiki: typeof G.wiki = [];
  G.wikiGrid.inBox(box, (w) => { if (inside(w.lon, w.lat)) wiki.push(w); });
  const by = (t: string, k?: string) => live.filter((e) => e.type === t && (!k || e.kind === k));
  const counts: Record<string, number> = {
    vehicles: vehicles.length, stops: stops.length, stations: stops.filter((s) => s.station).length,
    incidents: by('incident').filter((e) => e.kind !== 'roadworks').length, roadworks: by('incident', 'roadworks').length, cameras: by('camera').length,
    aircraft: by('aircraft').length, outages: by('outage', 'outage').length, 'planned-outages': by('outage', 'planned-outage').length, fires: by('fire').length,
    'weather-stations': by('weather-station').length, schools: assets.school, police: assets.police, 'fire-stations': assets.fire, ambulance: assets.ambulance, hospitals: assets.hospital,
    places: wiki.length, suburbs: hit.length,
  };
  const delays = vehicles.map((f) => f.properties.delaySeconds).filter((d): d is number => typeof d === 'number' && Math.abs(d) < 10800);
  const avg = delays.length ? delays.reduce((a, b) => a + b, 0) / delays.length : null;
  const cust = by('outage', 'outage').reduce((a, e) => a + (Number(e.props.customers_affected) || 0), 0);
  const events = queryEvents({ poly, sort: 'rank', limit: 50 });
  const metrics: AreaReport['metrics'] = [
    { label: 'Area', value: Math.round(area * 100) / 100, unit: 'km²' },
    { label: 'Population (est.)', value: pop ? Math.round(pop) : '–' },
    { label: 'Vehicles now', value: vehicles.length },
    { label: 'Avg delay inside', value: avg == null ? '–' : Math.round(avg / 60), unit: 'min', severity: avg != null && avg > 600 ? 'medium' : 'info' },
    { label: 'Incidents', value: counts.incidents, severity: by('incident', 'crash').length ? 'medium' : 'info' },
    { label: 'Customers without power', value: cust, severity: cust >= 1000 ? 'high' : cust >= 200 ? 'medium' : 'info' },
    { label: 'Cameras', value: counts.cameras },
    { label: 'Active events', value: events.filter((e) => (e as any).active).length },
  ];
  // top entities: incidents/outages/fires first, then stations, assets, delayed vehicles, cameras, places
  const c = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const withD = (r: EntityRef) => ({ ...r, distanceM: r.lon != null ? Math.round(dist(c[0], c[1], r.lon, r.lat!)) : undefined });
  const ents: (EntityRef & { distanceM?: number })[] = [
    ...[...by('incident').filter((e) => e.kind !== 'roadworks'), ...by('outage', 'outage'), ...by('fire')].map(liveRef),
    ...stops.filter((s) => s.station).map(stopRef),
    ...assets.list.filter((a) => a.kind !== 'school').map(assetRef),
    ...[...vehicles].sort((a, b) => (b.properties.delaySeconds ?? 0) - (a.properties.delaySeconds ?? 0)).slice(0, 15).map(vehicleRef),
    ...by('camera').map(liveRef),
    ...assets.list.filter((a) => a.kind === 'school').slice(0, 20).map(assetRef),
    ...wiki.filter((w) => w.heritage).slice(0, 20).map(wikiRef),
  ].slice(0, 120).map(withD);
  const crimeSa2 = [...G.sa2.values()].filter((s) => s.crime && inside(s.c[0], s.c[1]));
  const sections: AreaReport['sections'] = [
    { title: 'Suburbs', rows: hit.slice(0, 25).map(({ s, frac }) => ({ label: s.name, value: `${Math.round(frac * 100)}% inside${s.urp ? ` · pop ${fmtN(s.urp)}` : ''}` })) },
    { title: 'Counts', rows: Object.entries(counts).map(([label, value]) => ({ label, value })) },
    ...(crimeSa2.length ? [{ title: 'Crime (SA2 areas with centroid inside, 90 days)', rows: crimeSa2.sort((a, b) => b.crime!.total_offences - a.crime!.total_offences).slice(0, 10).map((s) => ({ label: s.name, value: `${s.crime!.total_offences} offences · top: ${s.crime!.top_offence}` })) }] : []),
  ];
  return {
    geometry: { type: 'Polygon', coordinates: roundGeom(poly, 1000)[0] as number[][][] },
    suburbs: hit.slice(0, 150).map(({ s }) => suburbRef(s)), // capped; counts.suburbs has the full number
    metrics, counts, entities: ents, events, sections, updated: nowS(),
  };
}
