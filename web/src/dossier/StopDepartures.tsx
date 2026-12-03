import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { delayClass, fmtDelay, fmtHM, toMs } from '../lib/time.ts';
import { openEntity } from '../state/nav.ts';
import type { Departure, DeparturesResponse } from '../types.ts';
import { RouteBadge } from '../components/RouteBadge.tsx';
import { useNow } from '../components/useNow.ts';

export function StopDepartures({ stopId }: { stopId: string }) {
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

  return (
    <>
      <div className="d-section">
        <span>Departures</span>
        <span className="grow" />
        <span className="live-dot" />
        <span className="mono dim">live · 30s</span>
      </div>
      <div className="board">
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
    <div className={`dep ${clickable ? 'clickable' : ''}`} onClick={() => d.vehicleId && openEntity({ type: 'vehicle', id: d.vehicleId, title: `${d.routeShortName ?? ''} → ${d.headsign ?? ''}` }, { pivot: true, track: true })} title={clickable ? 'Track this vehicle' : undefined}>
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
