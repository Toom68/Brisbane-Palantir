// Utilities & services: Energex power outages (Energy Queensland ArcGIS), Qld Health emergency department waits.
import { fetchJson } from '../../lib/http.ts';
import { Source, cleanGeom, isoFromMs, num, point, titleCase, type Feature, type Feed } from './util.ts';

const ENERGEX =
  'https://services.arcgis.com/bfVzktoY0OhzQCDj/ArcGIS/rest/services/VwEnergexOutages/FeatureServer/0/query?where=1%3D1&outFields=*&outSR=4326&f=geojson';

const outages = new Source<Feature[]>(300, async () => {
  const fc = await fetchJson<{ features?: any[]; error?: any }>(ENERGEX, { timeoutMs: 30000 });
  if (!fc.features) throw new Error(`Energex ArcGIS: ${JSON.stringify(fc.error ?? 'no features')}`);
  return fc.features.map((f): Feature => {
    const p = f.properties ?? {};
    const suburbs = p.SUBURBS ? titleCase(p.SUBURBS) : '';
    return {
      type: 'Feature',
      id: p.EVENT_ID ?? p.OBJECTID,
      geometry: cleanGeom(f.geometry),
      properties: {
        title: `${p.TYPE === 'UNPLANNED' ? 'Outage' : 'Planned outage'}: ${suburbs || 'unknown area'} (${p.CUSTOMERS_AFFECTED ?? '?'} customers)`,
        event_id: p.EVENT_ID,
        type: p.TYPE === 'UNPLANNED' ? 'Unplanned' : 'Planned',
        status: p.STATUS,
        customers_affected: p.CUSTOMERS_AFFECTED,
        suburbs,
        streets: p.STREETS ? titleCase(p.STREETS) : null,
        reason: p.REASON,
        start: isoFromMs(p.START),
        finish: isoFromMs(p.FINISH),
        estimated_fix: isoFromMs(p.EST_FIX_TIME),
        extracted: isoFromMs(p.EXTRACTED),
      },
    };
  });
});

const outageFeed = (slug: string, title: string, planned: boolean, color: string, description: string): Feed => ({
  slug,
  source: outages,
  features: async () =>
    (await outages.get()).filter(
      (f) => (f.properties.type === 'Planned') === planned && !['Cancelled', 'Completed', 'Restored'].includes(String(f.properties.status)),
    ),
  meta: {
    title,
    source: 'Energex (Energy Queensland)',
    theme: 'Utilities',
    geometry: 'polygon',
    refreshSeconds: 300,
    color,
    description,
    sourceUrl: 'https://www.energex.com.au/outages/outage-finder',
    tags: ['power', 'electricity', 'outages', 'live'],
  },
});

// ---- Queensland Health ED wait times (near real-time, via data.qld.gov.au datastore) ----
const DS = 'https://www.data.qld.gov.au/api/3/action/datastore_search';
const FACILITIES = 'ee37a52f-0874-4023-91f5-6a640f4f3712';
const METRICS = 'a5c8bddb-3ff5-442e-8cab-21729ab0390e';

const edWaits = new Source<Feature[]>(600, async () => {
  const [fac, met] = await Promise.all(
    [FACILITIES, METRICS].map((id) => fetchJson<any>(`${DS}?resource_id=${id}&limit=1000`).then((r) => r.result.records as any[])),
  );
  const byCode = new Map(met.map((m) => [m.FacilityCode, m]));
  return fac
    .filter((f) => num(f.FacilityLongitude) != null && num(f.FacilityLatitude) != null)
    .map((f): Feature => {
      const m = byCode.get(f.FacilityCode) ?? {};
      const waiting = num(m.Waiting);
      const median = num(m.MedianWaitAllCat);
      return {
        type: 'Feature',
        id: f.FacilityCode,
        geometry: point(num(f.FacilityLongitude)!, num(f.FacilityLatitude)!),
        properties: {
          title: `${f.FacilityNameShort ?? f.FacilityName}: ${waiting ?? '?'} waiting${median != null ? `, median ${median} min` : ''}`,
          facility: f.FacilityName,
          facility_type: f.FacilityType === 'MIIC' ? 'Minor injury & illness clinic' : f.FacilityType,
          waiting,
          median_wait_min: median,
          median_wait_cat45_min: num(m.MedianWaitCat45),
          treatment_spaces: f.NumberOfTreatmentSpaces,
          data_status: m.DataStatus,
          data_delay_hours: m.FacilityDataDelayHours,
          updated: m.DataUpdatedTimestamp ? `${m.DataUpdatedTimestamp}+10:00` : null,
          open_hours: f.OpenHours,
          address: f.Address,
          phone: f.ContactPhone,
          link: f.WebUrl,
          alert: f.CustomAlertActive === 'Y' && f.CustomAlertMessage ? String(f.CustomAlertMessage).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : null,
        },
      };
    });
});

export const serviceFeeds: Feed[] = [
  outageFeed('power-outages', 'Power outages (Energex, unplanned)', false, '#facc15', 'Current unplanned Energex electricity outages in South East Queensland: affected area polygons, customers affected, cause, estimated restoration.'),
  outageFeed('power-outages-planned', 'Planned power outages (Energex)', true, '#a3a3a3', 'Scheduled and in-progress planned Energex outages (maintenance) with affected streets, start and estimated finish.'),
  {
    slug: 'ed-waits',
    source: edWaits,
    features: () => edWaits.get(),
    meta: {
      title: 'Emergency department waits (Qld Health)',
      source: 'Queensland Health',
      theme: 'Health',
      geometry: 'point',
      refreshSeconds: 600,
      color: '#ec4899',
      description: 'Near real-time patients waiting and median wait (minutes) at major Queensland public hospital emergency departments and minor injury clinics. Published by Qld Health with a delay (see data_delay_hours).',
      sourceUrl: 'https://www.data.qld.gov.au/dataset/hospital-performance',
      tags: ['health', 'hospitals', 'emergency', 'live'],
    },
  },
];
