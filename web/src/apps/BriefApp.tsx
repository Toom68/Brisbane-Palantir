import { EntityIcon } from '../components/EntityIcon.tsx';
import { useNow } from '../components/useNow.ts';
import { CATEGORY_ICON, SEV_COLOR, TYPE_COLOR } from '../lib/entity.ts';
import { fmtNum } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, fmtDateTime, fmtDuration, fmtHM } from '../lib/time.ts';
import { setView } from '../state/app.ts';
import { fusion, loadBrief } from '../state/fusion.ts';
import { kpi } from '../state/kpi.ts';
import { openEntity, openEvent } from '../state/nav.ts';
import { transit } from '../state/transit.ts';
import { SevChip } from '../dossier/parts.tsx';
import type { Severity, SitRep } from '../types.ts';

export function Sparkline({ data, color = '#3d8bfd', w = 120, h = 28 }: { data: number[]; color?: string; w?: number; h?: number }) {
  const pts = data.filter((v) => Number.isFinite(v));
  if (pts.length < 2) return null;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min || 1;
  const xy = pts.map((v, i) => [(i / (pts.length - 1)) * w, h - 2 - ((v - min) / span) * (h - 4)]);
  const d = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  const last = xy[xy.length - 1];
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <path d={`${d}L${w},${h}L0,${h}Z`} fill={color} opacity={0.1} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.3} />
      <circle cx={last[0]} cy={last[1]} r={2} fill={color} />
    </svg>
  );
}

const STATUS_TEXT: Record<Severity, string> = {
  critical: 'CRITICAL',
  high: 'ELEVATED',
  medium: 'GUARDED',
  low: 'NORMAL',
  info: 'NORMAL',
};

export function BriefApp() {
  const brief = useStore(fusion, (s) => s.brief);
  const state = useStore(fusion, (s) => s.briefState);
  const err = useStore(fusion, (s) => s.briefError);
  const now = useNow(30_000);
  return (
    <div className="app-full brief">
      <div className="brief-inner">
        {!brief ? (
          <div className="empty" style={{ paddingTop: 80 }}>
            {state === 'error' ? `Situation report unavailable: ${err}` : 'Compiling situation report… (first launch can take up to a minute)'}
          </div>
        ) : (
          <BriefBody b={brief} now={now} />
        )}
      </div>
    </div>
  );
}

function BriefBody({ b, now }: { b: SitRep; now: number }) {
  return (
    <>
      <div className="brief-head" style={{ ['--sev' as string]: SEV_COLOR[b.status] }}>
        <div className="brief-status">
          <div className="k">CITY STATUS</div>
          <div className="v">{STATUS_TEXT[b.status] ?? b.status}</div>
          <SevChip s={b.status} />
        </div>
        <div className="brief-headline">
          <div className="k">
            SITREP · BRISBANE / SEQ · {fmtDateTime(b.generated * 1000)} AEST
            <span className="dim"> · {fmtAgo(b.generated * 1000, now)}</span>
          </div>
          <div className="h">{b.headline}</div>
        </div>
        <div className="brief-cta">
          <button className="btn" onClick={() => loadBrief()}>
            Refresh
          </button>
          <button className="btn on" onClick={() => setView('map')}>
            Enter operations ›
          </button>
        </div>
      </div>
      <div className="brief-metrics">
        {b.metrics.map((m, i) => (
          <div key={i} className="bm" style={m.severity ? { ['--sev' as string]: SEV_COLOR[m.severity] } : undefined}>
            <div className="bm-k">{m.label}</div>
            <div className={`bm-v ${m.severity && m.severity !== 'info' && m.severity !== 'low' ? 'sev' : ''}`}>
              {typeof m.value === 'number' ? fmtNum(m.value) : m.value}
              {m.unit && <small>{m.unit}</small>}
            </div>
            {m.trend && m.trend.length > 1 && <Sparkline data={m.trend} color={m.severity && m.severity !== 'low' && m.severity !== 'info' ? SEV_COLOR[m.severity] : '#3d8bfd'} w={150} h={30} />}
          </div>
        ))}
      </div>
      <div className="brief-grid">
        <div className="brief-col">
          {b.sections.map((s, i) => (
            <section key={i} className="card" style={s.severity ? { ['--sev' as string]: SEV_COLOR[s.severity] } : undefined}>
              <div className="card-h">
                <span>{s.title}</span>
                <span className="grow" />
                {s.severity && <SevChip s={s.severity} small />}
                <span className="mono dim">{s.items.length}</span>
              </div>
              {!s.items.length && <div className="card-empty">Nothing to report.</div>}
              {s.items.map((it, j) => (
                <div
                  key={j}
                  className={`brief-item ${it.entity ? 'link' : ''}`}
                  onClick={() => it.entity && openEntity(it.entity, { fly: true })}
                  title={it.entity ? `Open dossier: ${it.entity.title}` : undefined}
                >
                  <span className="bi-dot" style={{ background: it.severity ? SEV_COLOR[it.severity] : '#3a4a5c' }} />
                  <span className="bi-t">{it.text}</span>
                  {it.entity && (
                    <span className="bi-e">
                      <EntityIcon type={it.entity.type} size={11} color={TYPE_COLOR[it.entity.type]} />
                      {it.entity.type}
                    </span>
                  )}
                </div>
              ))}
            </section>
          ))}
        </div>
        <div className="brief-col">
          <section className="card">
            <div className="card-h">
              <span>Priority events</span>
              <span className="grow" />
              <button className="btn" onClick={() => setView('events')}>
                Stream ›
              </button>
            </div>
            {b.topEvents.map((e) => (
              <div key={e.id} className="brief-ev" onClick={() => openEvent(e)} style={{ ['--sev' as string]: SEV_COLOR[e.severity] }}>
                <span className="be-sev">{e.severity.toUpperCase()}</span>
                <span className="be-b">
                  <span className="be-t">
                    <EntityIcon type={CATEGORY_ICON[e.category] ?? 'event'} size={11} /> {e.title}
                  </span>
                  <span className="be-s mono">
                    {fmtHM(e.time * 1000)} · {fmtAgo(e.time * 1000, now)} · {e.source}
                  </span>
                </span>
              </div>
            ))}
            {!b.topEvents.length && <div className="card-empty">No priority events.</div>}
          </section>
          <NetworkStatus now={now} />
        </div>
      </div>
    </>
  );
}

function NetworkStatus({ now }: { now: number }) {
  const stats = useStore(transit, (s) => s.stats);
  const counts = useStore(transit, (s) => s.counts);
  const feeds = useStore(kpi, (s) => s.feeds);
  const fstatus = useStore(fusion, (s) => s.status);
  const onTime = stats?.onTimePct;
  return (
    <section className="card">
      <div className="card-h">
        <span>Network status</span>
      </div>
      <div className="net-grid">
        <div className="kv">
          <div className="k">Fleet live</div>
          <div className="v">{fmtNum(counts.total || stats?.vehicles?.total)}</div>
        </div>
        <div className="kv">
          <div className="k">On-time</div>
          <div className={`v ${onTime == null ? '' : onTime >= 85 ? 'd-ontime' : onTime >= 70 ? 'd-late' : 'd-verylate'}`}>{onTime == null ? '—' : `${onTime.toFixed(1)}%`}</div>
        </div>
        <div className="kv">
          <div className="k">Avg delay</div>
          <div className="v">{stats?.avgDelaySeconds == null ? '—' : fmtDuration(stats.avgDelaySeconds)}</div>
        </div>
        <div className="kv">
          <div className="k">Svc alerts</div>
          <div className="v">{fmtNum(stats?.alerts)}</div>
        </div>
      </div>
      <div className="mode-bars">
        {(['bus', 'rail', 'ferry', 'tram'] as const).map((m) => (
          <div key={m} className="bar-row">
            <span className="bar-k">{m}</span>
            <span className="bar-track">
              <span className="bar-fill" style={{ width: `${Math.min(100, ((counts[m] || 0) / Math.max(1, counts.total)) * 100)}%` }} />
            </span>
            <span className="bar-v mono">{fmtNum(counts[m])}</span>
          </div>
        ))}
      </div>
      <div className="card-sub">
        Data feeds · fusion <span className={`mono ${fstatus === 'live' ? 'd-ontime' : 'd-late'}`}>{fstatus.toUpperCase()}</span>
      </div>
      <div className="feed-grid">
        {(feeds ?? []).map((f) => (
          <div key={f.id} className="feed-i" title={`${f.id}${f.error ? ` — ${f.error}` : ''}`}>
            <span className={`led ${f.ok === false ? 'bad' : 'ok'}`} />
            <span className="feed-t">{f.title ?? f.id}</span>
            <span className="mono dim">{fmtNum(f.count)}</span>
          </div>
        ))}
        {!feeds && <div className="card-empty">Loading…</div>}
      </div>
      <div className="card-foot mono dim">{stats?.feedTimestamp ? `GTFS-RT ${fmtAgo(stats.feedTimestamp * 1000, now)}` : ''}</div>
    </section>
  );
}
