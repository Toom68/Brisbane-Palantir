import { normalizeHex } from '../lib/color.ts';
import { fmtNum } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { delayClass, fmtAgo, fmtDelay, fmtHM, toMs } from '../lib/time.ts';
import { MODE_COLORS } from '../map/icons.ts';
import { app } from '../state/app.ts';
import { flyTo, openEntity } from '../state/nav.ts';
import { transit } from '../state/transit.ts';
import type { UpcomingStop } from '../types.ts';
import { useNow } from '../components/useNow.ts';
import { setRouteFilter } from '../components/TransitPanel.tsx';
import { RouteBadge, MODE_LABEL } from '../components/RouteBadge.tsx';

/** Live telemetry + upcoming-stop timeline for the selected vehicle (from the realtime feed). */
export function VehicleLive({ id }: { id: string }) {
  const v = useStore(transit, (s) => s.selected);
  const detail = useStore(transit, (s) => s.detail);
  const dstate = useStore(transit, (s) => s.detailState);
  const derr = useStore(transit, (s) => s.detailError);
  const now = useNow(1000);
  const dv = detail?.vehicle && 'properties' in detail.vehicle ? detail.vehicle.properties : (detail?.vehicle as typeof v);
  const p = (v && v.id === id ? v : null) ?? dv ?? null;
  if (!p) return dstate === 'loading' ? <div className="empty">Acquiring telemetry…</div> : <div className="empty">Vehicle not in the live feed.</div>;
  const color = normalizeHex(p.routeColor, MODE_COLORS[p.mode]);
  const dc = delayClass(p.delaySeconds);
  const upcoming = detail?.upcoming ?? [];
  return (
    <>
      <div className="d-section">
        <span>Live telemetry</span>
        <span className="grow" />
        <span className="live-dot" />
        <span className="mono dim">{p.timestamp ? fmtAgo(p.timestamp * 1000, now) : ''}</span>
      </div>
      <div className="veh-head">
        <RouteBadge name={p.routeShortName} color={p.routeColor} mode={p.mode} size="lg" />
        <div className="grow">
          <div className="veh-hs">{p.headsign ? `→ ${p.headsign}` : 'In service'}</div>
          <div className="dim">
            {MODE_LABEL[p.mode]} · {p.routeLongName}
          </div>
        </div>
        {p.routeId && (
          <button className="btn" onClick={() => setRouteFilter(p.routeId!)} title="Show only this route's vehicles">
            Route only
          </button>
        )}
      </div>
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
      </div>
      <div className="d-section">
        <span>Upcoming stops</span>
        <span className="grow" />
        {dstate === 'loading' && <span className="spinner" />}
        <span className="mono dim">{upcoming.length || ''}</span>
      </div>
      {dstate === 'error' && !upcoming.length && <div className="empty">Trip predictions unavailable ({derr}).</div>}
      {dstate === 'ready' && !upcoming.length && <div className="empty">No upcoming stop predictions.</div>}
      <div className="timeline" style={{ ['--rc' as string]: color }}>
        {upcoming.slice(0, 30).map((u, i) => (
          <TimelineRow key={`${u.stopId}-${i}`} u={u} now={now} />
        ))}
      </div>
    </>
  );
}

function TimelineRow({ u, now }: { u: UpcomingStop; now: number }) {
  const t = toMs(u.arrivalTime ?? u.departureTime);
  const mins = t != null ? Math.round((t - now) / 60000) : null;
  const dc = delayClass(u.delaySeconds);
  const go = () => {
    app.set({ following: false });
    openEntity({ type: 'stop', id: u.stopId, title: u.stopName ?? u.stopId, lon: u.lon, lat: u.lat, layerId: 'transit:stops' }, { pivot: true });
    if (Number.isFinite(u.lon) && Number.isFinite(u.lat)) flyTo(u.lon!, u.lat!, 15.5);
  };
  return (
    <div className="tl-row" onClick={go} title={`Pivot to stop ${u.stopId}`}>
      <span className="tl-time">{t != null ? fmtHM(t) : '—'}</span>
      <span className="tl-rail" />
      <span className="tl-name">{u.stopName ?? u.stopId}</span>
      <span className={`tl-eta d-${dc}`}>
        {mins == null ? '' : mins <= 0 ? 'due' : `${mins} min`}
        {u.delaySeconds != null && Math.abs(u.delaySeconds) >= 60 && (
          <span className="dim">
            {' '}
            {u.delaySeconds > 0 ? '+' : '−'}
            {Math.round(Math.abs(u.delaySeconds) / 60)}
          </span>
        )}
      </span>
    </div>
  );
}

function compass(b: number) {
  return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((b % 360) + 360) / 45) % 8];
}
