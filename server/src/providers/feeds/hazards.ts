// Hazards: QFD bushfire incidents/warnings, DEA satellite fire hotspots, Geoscience Australia earthquakes.
import { fetchJson } from '../../lib/http.ts';
import { Source, cleanGeom, geomTouches, num, point, round, titleCase, validLonLat, type Feature, type Feed } from './util.ts';

const QFD = 'https://publiccontent-gis-psba-qld-gov-au.s3.amazonaws.com/content/Feeds/BushfireCurrentIncidents/bushfireAlert.json';

const bushfires = new Source<Feature[]>(300, async () => {
  const fc = await fetchJson<{ features: any[] }>(QFD);
  return fc.features
    .map((f) => f.properties ?? {})
    .filter((p) => validLonLat(p.Longitude, p.Latitude))
    .map((p): Feature => ({
      type: 'Feature',
      id: p.UniqueID ?? p.OBJECTID,
      geometry: point(p.Longitude, p.Latitude), // source geometry is EPSG:3857; use the WGS84 attributes
      properties: {
        title: p.WarningTitle ?? `${p.GroupedType} - ${p.Locality}`,
        warning_level: p.WarningLevel,
        status: p.CurrentStatus,
        incident_type: p.Incident_Type ?? p.GroupedType,
        locality: p.Locality ? titleCase(p.Locality) : null,
        location: p.Location && p.Location !== 'Unknown' ? p.Location : null,
        lga: p.LGA,
        region: p.Jurisdiction,
        vehicles_assigned: p.VehiclesAssigned,
        vehicles_on_scene: p.VehiclesOnScene,
        call_to_action: p.CallToAction,
        warning_text: p.WarningText && p.WarningText !== p.CallToAction ? p.WarningText : null,
        started: p.ItemDateTimeLocal_ISO,
        published: p.PublishDateLocal_ISO,
        expires: p.ItemExpiryDateTimeLocal_ISO,
        id: p.UniqueID,
      },
    }));
});

// DEA Hotspots (Himawari/MODIS/VIIRS) for the last 72h over SE Qld. WFS bbox is lon,lat order here.
const HOTSPOT_BBOX = '151.5,-28.6,154,-26';
const hotspots = new Source<Feature[]>(900, async () => {
  const url =
    'https://hotspots.dea.ga.gov.au/geoserver/public/wfs?service=WFS&version=1.1.0&request=GetFeature' +
    `&typeName=public:hotspots_three_days&outputFormat=application/json&bbox=${HOTSPOT_BBOX},EPSG:4326`;
  const fc = await fetchJson<{ features: any[] }>(url, { timeoutMs: 30000 });
  return fc.features.map((f): Feature => {
    const p = f.properties ?? {};
    return {
      type: 'Feature',
      id: p.id,
      geometry: cleanGeom(f.geometry),
      properties: {
        title: `Hotspot ${p.satellite ?? ''} ${p.datetime ?? ''}`.trim(),
        satellite: p.satellite,
        sensor: p.sensor,
        product: p.product,
        observed: p.datetime ?? p.start_dt,
        hours_ago: round(num(p.hours_since_hotspot), 1),
        confidence_pct: p.confidence,
        power_mw: p.power,
        temp_k: p.temp_kelvin,
        accuracy: p.accuracy,
        fire_category: p.fire_category_name,
      },
    };
  });
});

const quakes = new Source<Feature[]>(900, async () => {
  const fc = await fetchJson<{ features: any[] }>(
    'https://earthquakes.ga.gov.au/geoserver/earthquakes/wfs?service=WFS&request=getfeature&typeNames=earthquakes:earthquakes_seven_days&outputFormat=application/json',
  );
  const now = Date.now() + 3600_000;
  return fc.features
    .filter((f) => {
      const p = f.properties ?? {};
      const t = Date.parse(p.epicentral_time ?? p.origin_time);
      // drop hidden/placeholder events (e.g. year-2100 test records) and far-away regions
      return p.display_flag === 'Y' && t < now && geomTouches(f.geometry, [90, -60, 180, 10]);
    })
    .map((f): Feature => {
      const p = f.properties ?? {};
      const mag = round(num(p.preferred_magnitude), 1);
      return {
        type: 'Feature',
        id: p.event_id,
        geometry: cleanGeom(f.geometry),
        properties: {
          title: `M${mag ?? '?'} - ${p.description ?? ''}`,
          magnitude: mag,
          magnitude_type: p.preferred_magnitude_type,
          depth_km: round(num(p.depth), 1),
          time: p.epicentral_time ?? p.origin_time,
          hours_ago: round(num(p.hours_since_quake), 1),
          description: p.description,
          in_australia: p.located_in_australia === 'Y',
          status: p.evaluation_status,
          felt_report: p.felt_report_url,
          event_id: p.event_id,
        },
      };
    })
    .sort((a, b) => String(b.properties.time).localeCompare(String(a.properties.time)));
});

export const hazardFeeds: Feed[] = [
  {
    slug: 'bushfires',
    source: bushfires,
    features: () => bushfires.get(),
    meta: {
      title: 'Bushfire incidents & warnings (QFD)',
      source: 'Queensland Fire Department',
      theme: 'Hazards',
      geometry: 'point',
      refreshSeconds: 300,
      color: '#dc2626',
      description: 'Current Queensland Fire Department vegetation fire incidents and bushfire warnings (Information / Advice / Watch and Act / Emergency) statewide.',
      sourceUrl: 'https://www.fire.qld.gov.au/Current-Incidents',
      tags: ['fire', 'bushfire', 'emergency', 'live'],
    },
  },
  {
    slug: 'fire-hotspots',
    source: hotspots,
    features: () => hotspots.get(),
    meta: {
      title: 'Satellite fire hotspots (72h)',
      source: 'Digital Earth Australia Hotspots (Geoscience Australia)',
      theme: 'Hazards',
      geometry: 'point',
      refreshSeconds: 900,
      color: '#fb923c',
      description: 'Satellite-detected thermal hotspots (Himawari-9, MODIS, VIIRS) over South East Queensland in the last 72 hours. Not every hotspot is a fire; ~2 km positional accuracy for Himawari.',
      sourceUrl: 'https://hotspots.dea.ga.gov.au/',
      tags: ['fire', 'satellite', 'hotspots', 'live'],
    },
  },
  {
    slug: 'earthquakes',
    source: quakes,
    features: () => quakes.get(),
    meta: {
      title: 'Earthquakes (last 7 days)',
      source: 'Geoscience Australia',
      theme: 'Hazards',
      geometry: 'point',
      refreshSeconds: 900,
      color: '#7c3aed',
      description: 'Earthquakes located by Geoscience Australia in the last 7 days across Australia and the surrounding region (magnitude, depth, time). Size by `magnitude`.',
      sourceUrl: 'https://earthquakes.ga.gov.au/',
      tags: ['earthquakes', 'seismic', 'live'],
    },
  },
];
