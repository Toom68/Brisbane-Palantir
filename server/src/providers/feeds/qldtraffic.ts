// QLDTraffic (Department of Transport and Main Roads) events + traffic webcams, filtered to South East Queensland.
import { fetchJson } from '../../lib/http.ts';
import { SEQ, Source, cleanGeom, geomTouches, type Feature, type Feed } from './util.ts';

const KEY = process.env.QLDTRAFFIC_API_KEY ?? '3e83add325cbb69ac4d8e5bf433d770b'; // public key published by QLDTraffic
const API = 'https://api.qldtraffic.qld.gov.au';
const SITE = 'https://qldtraffic.qld.gov.au';
const SOURCE = 'QLDTraffic (TMR)';

const events = new Source<Feature[]>(60, async () => {
  const fc = await fetchJson<{ features: any[] }>(`${API}/v2/events?apikey=${KEY}`, { timeoutMs: 30000 });
  return fc.features
    .filter((f) => f.geometry && geomTouches(f.geometry, SEQ))
    .map((f): Feature => {
      const p = f.properties ?? {};
      const r = p.road_summary ?? {};
      const im = p.impact ?? {};
      const d = p.duration ?? {};
      const kind = p.event_subtype && p.event_subtype !== 'N/A' ? p.event_subtype : p.event_type;
      return {
        type: 'Feature',
        id: p.id,
        geometry: cleanGeom(f.geometry),
        properties: {
          title: [kind, [r.road_name, r.locality].filter(Boolean).join(', ')].filter(Boolean).join(': '),
          id: p.id,
          event_type: p.event_type,
          event_subtype: p.event_subtype,
          due_to: p.event_due_to,
          priority: p.event_priority,
          status: p.status,
          description: p.description,
          advice: p.advice,
          information: p.information,
          road: r.road_name,
          locality: r.locality,
          postcode: r.postcode,
          lga: r.local_government_area,
          district: r.district,
          direction: im.direction,
          towards: im.towards,
          impact: [im.impact_type, im.impact_subtype].filter(Boolean).join(' - ') || null,
          delay: im.delay,
          start: d.start,
          end: d.end,
          last_updated: p.last_updated,
          next_inspection: p.next_inspection,
          image: p.image ?? undefined,
          link: p.web_link ?? undefined,
          provided_by: p.source?.provided_by,
        },
      };
    });
});

const webcams = new Source<Feature[]>(1800, async () => {
  const fc = await fetchJson<{ features: any[] }>(`${API}/v1/webcams?apikey=${KEY}`);
  return fc.features
    .filter((f) => f.geometry && geomTouches(f.geometry, SEQ))
    .map((f): Feature => {
      const p = f.properties ?? {};
      return {
        type: 'Feature',
        id: p.id,
        geometry: cleanGeom(f.geometry),
        properties: {
          title: p.description,
          id: p.id,
          image: p.image_url,
          direction: p.direction,
          locality: p.locality,
          postcode: p.postcode,
          district: p.district,
          info: p.extra_info,
        },
      };
    });
});

const eventFeed = (slug: string, title: string, types: string[], color: string, description: string): Feed => ({
  slug,
  source: events,
  features: async () => (await events.get()).filter((f) => types.includes(String(f.properties.event_type))),
  meta: {
    title,
    source: SOURCE,
    theme: 'Traffic',
    geometry: 'mixed',
    refreshSeconds: 60,
    color,
    description: `${description} Live from the QLDTraffic API, filtered to South East Queensland. Points and affected road segments.`,
    sourceUrl: SITE,
    tags: ['traffic', 'live', 'roads'],
  },
});

const KNOWN = ['Crash', 'Roadworks', 'Flooding', 'Special event', 'Congestion'];

export const qldTrafficFeeds: Feed[] = [
  eventFeed('traffic-crashes', 'Traffic crashes', ['Crash'], '#e11d48', 'Current road crashes reported by Queensland Transport and Main Roads.'),
  {
    ...eventFeed('traffic-hazards', 'Road hazards', ['Hazard'], '#f97316', 'Current road hazards: road damage, debris, stationary vehicles, signal faults, adverse conditions.'),
    // also catch any unknown future event types here so nothing is dropped
    features: async () => (await events.get()).filter((f) => !KNOWN.includes(String(f.properties.event_type))),
  },
  eventFeed('traffic-flooding', 'Road flooding', ['Flooding'], '#0ea5e9', 'Roads affected by flash or long-term flooding.'),
  eventFeed('traffic-roadworks', 'Roadworks', ['Roadworks'], '#eab308', 'Planned and current roadworks on state-controlled roads.'),
  eventFeed('traffic-special-events', 'Special events (traffic)', ['Special event'], '#a855f7', 'Special events affecting traffic (concerts, sport, closures).'),
  eventFeed('traffic-congestion', 'Traffic congestion', ['Congestion'], '#dc2626', 'Reported congestion events.'),
  {
    slug: 'traffic-cameras',
    source: webcams,
    features: () => webcams.get(),
    meta: {
      title: 'Traffic cameras (QLDTraffic)',
      source: SOURCE,
      theme: 'Traffic',
      geometry: 'point',
      refreshSeconds: 60,
      color: '#14b8a6',
      description:
        'TMR traffic webcams in South East Queensland. Each feature has an `image` property with the latest JPEG snapshot (refreshes about every minute; append a cache-buster query param).',
      sourceUrl: SITE,
      tags: ['traffic', 'cameras', 'live'],
    },
  },
];
