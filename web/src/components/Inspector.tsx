import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { fmtCoord, fmtNum } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { delayClass, fmtAgo, fmtDelay, fmtHM, toMs } from '../lib/time.ts';
import { mapCtl } from '../map/controller.ts';
import { bboxOf, representativePoint } from '../map/geo.ts';
import { MODE_COLORS } from '../map/icons.ts';
import { transitCtl } from '../map/transit.ts';
import { app, openTable, select, type PickedFeature } from '../state/app.ts';
import { transit } from '../state/transit.ts';
import type { Departure, DeparturesResponse, UpcomingStop } from '../types.ts';
import { Icon } from './Icon.tsx';
import { PropsTable } from './PropsTable.tsx';
import { MODE_LABEL, RouteBadge } from './RouteBadge.tsx';
import { setRouteFilter } from './TransitPanel.tsx';
import { useNow } from './useNow.ts';
import { normalizeHex } from '../lib/color.ts';

export function Inspector() {
  const sel = useStore(app, (s) => s.selection);
  if (!sel) return null;
  return (
    <aside className="panel right">
      {sel.type === 'features' && <FeatureInspector key={sel.lngLat.join()} />}
      {sel.type === 'vehicle' && <VehicleInspector key={sel.id} id={sel.id} />}
      {sel.type === 'stop' && <StopBoard key={sel.stopId} stopId={sel.stopId} name={sel.name} lngLat={sel.lngLat} />}
    </aside>
  );
}

function CloseBtn() {
  return (
    <button className="icon-btn" title="Close (Esc)" onClick={() => select(null)}>
      <Icon name="close" size={12} />
    </button>
  );
}

// ---------------- features ----------------
function FeatureInspector() {
  const sel = useStore(app, (s) => (s.selection?.type === 'features' ? s.selection : null));
  const byId = useStore(app, (s) => s.catalogById);
  if (!sel) return null;
  const item: PickedFeature | undefined = sel.items[sel.index] ?? sel.items[0];
  if (!item) return null;
  const entry = byId.get(item.layerId);
  const pt = representativePoint(item.geometry) ?? sel.lngLat;
  const setIndex = (index: number) => app.set({ selection: { ...sel, index } });
  const zoomTo = () => {
    const b = item.geometry ? bboxOf(item.geometry) : null;
    if (b && (b[2] - b[0] > 1e-6 || b[3] - b[1] > 1e-6)) mapCtl.map.fitBounds(b, { padding: 80, maxZoom: 18, duration: 800 });
    else mapCtl.map.flyTo({ center: pt, zoom: Math.max(mapCtl.map.getZoom(), 16) });
  };
  return (
    <>
      <div className="insp-head">
        <div className="grow">
          <div className="insp-kicker">
            <span className="swatch" style={{ background: item.color }} />
            {item.layerTitle}
          </div>
          <div className="insp-title">{item.title}</div>
          <div className="insp-sub">
            {entry?.source ?? ''} {item.geometry?.type ? `· ${item.geometry.type}` : ''}
          </div>
        </div>
        <CloseBtn />
      </div>
      <div className="insp-actions">
        <button className="btn" onClick={zoomTo}>
          <Icon name="target" size={12} /> Zoom to
        </button>
        <button className="btn" onClick={() => navigator.clipboard?.writeText(fmtCoord(pt[0], pt[1], 6))} title="Copy lat, lon">
          <Icon name="copy" size={12} /> <span className="mono">{fmtCoord(pt[0], pt[1], 5)}</span>
        </button>
        {entry && entry.kind !== 'remote-geo' && (
          <button className="btn" onClick={() => openTable(entry.id, 'features')}>
            <Icon name="table" size={12} /> Table
          </button>
        )}
        {entry?.sourceUrl && (
          <a className="btn" href={entry.sourceUrl} target="_blank" rel="noreferrer">
            <Icon name="ext" size={12} /> Source
          </a>
        )}
      </div>
      {sel.items.length > 1 && (
        <div className="feat-list">
          <div className="section-title">
            <span className="grow">{sel.items.length} features at this point</span>
          </div>
          {sel.items.map((f, i) => (
            <div key={i} className={`feat-li ${i === sel.index ? 'on' : ''}`} onClick={() => setIndex(i)}>
              <span className="swatch" style={{ background: f.color }} />
              <span className="t">{f.title}</span>
              <span className="l">{f.layerTitle}</span>
            </div>
          ))}
        </div>
      )}
      <div className="insp-body">
        <PropsTable props={item.properties} />
      </div>
    </>
  );
}

// ---------------- vehicle ----------------
function VehicleInspector({ id }: { id: string }) {
  const v = useStore(transit, (s) => s.selected);
  const detail = useStore(transit, (s) => s.detail);
  const dstate = useStore(transit, (s) => s.detailState);
  const derr = useStore(transit, (s) => s.detailError);
  const following = useStore(app, (s) => s.following);
  const now = useNow(1000);
  const dv = detail?.vehicle && 'properties' in detail.vehicle ? detail.vehicle.properties : (detail?.vehicle as typeof v);
  const p = v ?? dv ?? null;
  if (!p)
    return (
      <>
        <div className="insp-head">
          <div className="grow">
            <div className="insp-kicker">Vehicle</div>
            <div className="insp-title mono">{id}</div>
            <div className="insp-sub">{dstate === 'loading' ? 'Loading…' : 'Vehicle no longer in feed.'}</div>
          </div>
          <CloseBtn />
        </div>
      </>
    );
  const color = normalizeHex(p.routeColor, MODE_COLORS[p.mode]);
  const dc = delayClass(p.delaySeconds);
  const trip = detail?.trip ?? null;
  const upcoming = detail?.upcoming ?? [];
  return (
    <>
      <div className="insp-head">
        <RouteBadge name={p.routeShortName} color={p.routeColor} mode={p.mode} size="lg" />
        <div className="grow">
          <div className="insp-kicker">
            {MODE_LABEL[p.mode] ?? p.mode} · <span className="mono">#{p.label ?? p.id}</span>
          </div>
          <div className="insp-title">{p.headsign ? `→ ${p.headsign}` : (p.routeLongName ?? 'In service')}</div>
          <div className="insp-sub">{p.routeLongName}</div>
        </div>
        <CloseBtn />
      </div>
      <div className="insp-actions">
        <button className={`btn amber ${following ? 'on' : ''}`} onClick={() => app.set({ following: !following })}>
          <Icon name="follow" size={12} /> {following ? 'Following' : 'Follow'}
        </button>
        <button className="btn" onClick={() => transitCtl.selectVehicle(id, following)}>
          <Icon name="target" size={12} /> Locate
        </button>
        {p.routeId && (
          <button className="btn" onClick={() => setRouteFilter(p.routeId!)}>
            <Icon name="bus" size={12} /> Route {p.routeShortName} only
          </button>
        )}
      </div>
      <div className="insp-body">
        <div className="kv-grid">
          <div className="kv">
            <div className="k">Schedule</div>
            <div className={`v d-${dc}`}>{fmtDelay(p.delaySeconds)}</div>
          </div>
          <div className="kv">
            <div className="k">Speed</div>
            <div className="v">{p.speed != null ? `${fmtNum(Math.round(p.speed * 3.6))} km/h` : '—'}</div>
          </div>
          <div className="kv">
            <div className="k">Occupancy</div>
            <div className="v" title={p.occupancy}>
              {p.occupancy ? p.occupancy.replace(/_/g, ' ').toLowerCase() : '—'}
            </div>
          </div>
          <div className="kv">
            <div className="k">Heading</div>
            <div className="v">{p.bearing != null ? `${Math.round(p.bearing)}° ${compass(p.bearing)}` : '—'}</div>
          </div>
          <div className="kv">
            <div className="k">Position age</div>
            <div className="v">{p.timestamp ? fmtAgo(p.timestamp * 1000, now) : '—'}</div>
          </div>
          <div className="kv">
            <div className="k">Trip</div>
            <div className="v" title={p.tripId}>
              {p.tripId ?? '—'}
            </div>
          </div>
        </div>
        <div className="section-title">
          <span className="grow">Upcoming stops</span>
          {dstate === 'loading' && <span className="spinner" />}
          <span className="mono">{upcoming.length || ''}</span>
        </div>
        {dstate === 'error' && !upcoming.length && <div className="empty">Trip details unavailable ({derr}).</div>}
        {dstate === 'ready' && !upcoming.length && <div className="empty">No upcoming stop predictions.</div>}
        <div className="timeline" style={{ ['--rc' as string]: color }}>
          {upcoming.map((u, i) => (
            <TimelineRow key={`${u.stopId}-${i}`} u={u} now={now} />
          ))}
        </div>
        {trip && Object.keys(trip).length > 0 && (
          <>
            <div className="section-title">
              <span className="grow">Trip</span>
            </div>
            <PropsTable props={trip} />
          </>
        )}
      </div>
    </>
  );
}

function TimelineRow({ u, now }: { u: UpcomingStop; now: number }) {
  const t = toMs(u.arrivalTime ?? u.departureTime);
  const mins = t != null ? Math.round((t - now) / 60000) : null;
  const dc = delayClass(u.delaySeconds);
  const go = () => {
    if (Number.isFinite(u.lon) && Number.isFinite(u.lat)) {
      mapCtl.map.flyTo({ center: [u.lon!, u.lat!], zoom: Math.max(mapCtl.map.getZoom(), 15.5) });
      app.set({ following: false });
    }
  };
  return (
    <div className="tl-row" onClick={go} title={u.stopId}>
      <span className="tl-time">{t != null ? fmtHM(t) : '—'}</span>
      <span className="tl-rail" />
      <span className="tl-name">{u.stopName ?? u.stopId}</span>
      <span className={`tl-eta d-${dc}`}>
        {mins == null ? '' : mins <= 0 ? 'due' : `${mins} min`}
        {u.delaySeconds != null && Math.abs(u.delaySeconds) >= 60 && (
          <span className="dim"> {u.delaySeconds > 0 ? '+' : '−'}{Math.round(Math.abs(u.delaySeconds) / 60)}</span>
        )}
      </span>
    </div>
  );
}

function compass(b: number) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((b % 360) + 360) / 45) % 8];
}

// ---------------- stop departures ----------------
function StopBoard({ stopId, name, lngLat }: { stopId: string; name?: string; lngLat?: [number, number] }) {
  const [data, setData] = useState<DeparturesResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const now = useNow(1000);

  useEffect(() => {
    let alive = true;
    let ctrl = new AbortController();
    const load = async () => {
      ctrl.abort();
      ctrl = new AbortController();
      try {
        const d = await api.departures(stopId, ctrl.signal);
        if (!alive) return;
        setData(d);
        setErr(null);
      } catch (e) {
        if (!alive || ctrl.signal.aborted) return;
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (alive) setLoading(false);
      }
    };
    load();
    const t = setInterval(load, 30_000);
    return () => {
      alive = false;
      ctrl.abort();
      clearInterval(t);
    };
  }, [stopId]);

  const deps = useMemo(() => {
    const list = (data?.departures ?? []).map((d) => ({ d, t: toMs(d.time) }));
    return list.filter((x) => x.t == null || x.t > now - 60_000).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  }, [data, now]);

  const stopName = data?.stop?.name ?? name ?? stopId;
  const pos: [number, number] | undefined =
    data?.stop && Number.isFinite(data.stop.lon) && Number.isFinite(data.stop.lat) ? [data.stop.lon!, data.stop.lat!] : lngLat;

  return (
    <>
      <div className="insp-head">
        <div className="grow">
          <div className="insp-kicker">
            Departures · <span className="mono">{data?.stop?.code ?? stopId}</span>
          </div>
          <div className="insp-title">{stopName}</div>
          <div className="insp-sub">
            <span className="live-dot" /> live board · refreshes every 30s
          </div>
        </div>
        <CloseBtn />
      </div>
      {pos && (
        <div className="insp-actions">
          <button className="btn" onClick={() => mapCtl.map.flyTo({ center: pos, zoom: Math.max(mapCtl.map.getZoom(), 16) })}>
            <Icon name="target" size={12} /> Zoom to stop
          </button>
          <span className="btn mono" style={{ cursor: 'default' }}>
            {fmtCoord(pos[0], pos[1], 5)}
          </span>
        </div>
      )}
      <div className="insp-body board">
        {loading && !data ? (
          <div className="empty">
            <span className="spinner" style={{ display: 'inline-block' }} /> Loading departures…
          </div>
        ) : err && !data ? (
          <div className="empty">Departures unavailable ({err}).</div>
        ) : deps.length === 0 ? (
          <div className="empty">No upcoming departures.</div>
        ) : (
          deps.map(({ d, t }, i) => <DepRow key={`${d.tripId ?? i}-${i}`} d={d} t={t} now={now} />)
        )}
      </div>
    </>
  );
}

function DepRow({ d, t, now }: { d: Departure; t: number | null; now: number }) {
  const secs = t != null ? Math.round((t - now) / 1000) : null;
  const mins = secs != null ? Math.floor(secs / 60) : null;
  const dc = delayClass(d.delaySeconds);
  const clickable = !!d.vehicleId;
  return (
    <div className={`dep ${clickable ? 'clickable' : ''}`} onClick={() => d.vehicleId && transitCtl.selectVehicle(d.vehicleId, true)} title={clickable ? 'Track this vehicle' : undefined}>
      <RouteBadge name={d.routeShortName} color={d.routeColor} mode={d.mode} />
      <div className="hs">
        <div className="h">{d.headsign ?? '—'}</div>
        <div className="m">
          <span>{t != null ? fmtHM(t) : '—'}</span>
          {d.realtime ? (
            <span className="rt-ind" title="Real-time prediction">
              <span className="live-dot" /> RT
            </span>
          ) : (
            <span className="rt-ind sched">scheduled</span>
          )}
          {d.delaySeconds != null && <span className={`d-${dc}`}>{fmtDelay(d.delaySeconds)}</span>}
        </div>
      </div>
      <div className="cd">
        {secs == null ? '—' : secs <= 30 ? <span className="due">DUE</span> : mins! < 60 ? `${mins} min` : fmtHM(t!)}
        {secs != null && secs > 30 && secs < 600 && <small>{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</small>}
      </div>
    </div>
  );
}
