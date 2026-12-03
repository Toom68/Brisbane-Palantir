import { useMemo, useRef, useState, type MouseEvent as RME } from 'react';
import { CATEGORY_ICON, SEV_COLOR, SEV_RANK } from '../lib/entity.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, fmtHM } from '../lib/time.ts';
import { EntityIcon } from '../components/EntityIcon.tsx';
import { useNow } from '../components/useNow.ts';
import { filteredEvents, fusion, setFilter } from '../state/fusion.ts';
import { openEvent } from '../state/nav.ts';
import { setView } from '../state/app.ts';
import type { IntelEvent, Severity } from '../types.ts';

const HOURS = 24;
const BIN_MIN = 30;
const NBINS = (HOURS * 60) / BIN_MIN;

/** Always-visible 24 h event histogram with brush + live ticker. */
export function EventStrip() {
  const events = useStore(fusion, (s) => s.events);
  const filter = useStore(fusion, (s) => s.filter);
  const state = useStore(fusion, (s) => s.eventsState);
  const now = useNow(30_000);
  const svgRef = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);

  const t1 = Math.ceil(now / 1000 / (BIN_MIN * 60)) * BIN_MIN * 60;
  const t0 = t1 - HOURS * 3600;
  const s = fusion.get();
  const visible = useMemo(() => filteredEvents({ ...s, events, filter }, { ignoreRange: true }), [events, filter]); // eslint-disable-line
  const bins = useMemo(() => {
    const b = Array.from({ length: NBINS }, () => ({ n: 0, sev: 'info' as Severity }));
    for (const e of visible) {
      const i = Math.floor((e.time - t0) / (BIN_MIN * 60));
      if (i < 0 || i >= NBINS) continue;
      b[i].n++;
      if (SEV_RANK[e.severity] > SEV_RANK[b[i].sev]) b[i].sev = e.severity;
    }
    return b;
  }, [visible, t0]);
  const max = Math.max(1, ...bins.map((b) => b.n));

  const W = 1000;
  const H = 34;
  const toT = (x: number) => t0 + (x / W) * (t1 - t0);
  const toX = (t: number) => ((t - t0) / (t1 - t0)) * W;
  const evX = (e: RME) => {
    const r = svgRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(W, ((e.clientX - r.left) / r.width) * W));
  };
  const onDown = (e: RME) => {
    const x = evX(e);
    setDrag({ a: x, b: x });
  };
  const onMove = (e: RME) => drag && setDrag({ ...drag, b: evX(e) });
  const onUp = () => {
    if (!drag) return;
    const [a, b] = [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)];
    setDrag(null);
    if (b - a < 4) {
      setFilter({ range: null });
      return;
    }
    setFilter({ range: [Math.floor(toT(a)), Math.ceil(toT(b))] });
  };
  const range = filter.range;
  const brush = drag ? [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)] : range ? [toX(range[0]), toX(range[1])] : null;

  const latest = visible.slice(0, 12);
  const counts = useMemo(() => {
    const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const e of visible) c[e.severity]++;
    return c;
  }, [visible]);

  return (
    <footer className="strip">
      <div className="strip-counts" onClick={() => setView('events')} title="Open event stream">
        <div className="strip-k">EVENTS · 24H</div>
        <div className="strip-sev">
          {(['critical', 'high', 'medium', 'low'] as Severity[]).map((sv) => (
            <span key={sv} className="sev-count" style={{ color: SEV_COLOR[sv] }} title={sv}>
              <i style={{ background: SEV_COLOR[sv] }} />
              {counts[sv]}
            </span>
          ))}
        </div>
      </div>
      <div className="strip-hist">
        <svg ref={svgRef} viewBox={`0 0 ${W} ${H + 12}`} preserveAspectRatio="none" onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp} onMouseLeave={() => drag && onUp()}>
          {bins.map((b, i) => {
            const h = b.n ? Math.max(2, (b.n / max) * H) : 0;
            const x = (i / NBINS) * W;
            return <rect key={i} x={x + 1} y={H - h} width={W / NBINS - 2} height={h} fill={SEV_COLOR[b.sev]} opacity={b.n ? 0.85 : 0} />;
          })}
          <line x1={0} x2={W} y1={H + 0.5} y2={H + 0.5} stroke="#2a3949" />
          {Array.from({ length: HOURS / 3 + 1 }, (_, i) => {
            const t = t0 + i * 3 * 3600;
            const x = toX(t);
            return (
              <g key={i}>
                <line x1={x} x2={x} y1={H} y2={H + 4} stroke="#3a4a5c" />
                <text x={Math.min(W - 18, Math.max(2, x - 14))} y={H + 11.5} className="hist-tick">
                  {fmtHM(t * 1000)}
                </text>
              </g>
            );
          })}
          {brush && <rect x={brush[0]} y={0} width={Math.max(1, brush[1] - brush[0])} height={H} className="hist-brush" />}
        </svg>
        {range && (
          <button className="brush-clear" onClick={() => setFilter({ range: null })} title="Clear time filter">
            {fmtHM(range[0] * 1000)}–{fmtHM(range[1] * 1000)} ×
          </button>
        )}
      </div>
      <div className="strip-ticker">
        {state === 'error' && !events.length ? (
          <span className="dim">Event stream unavailable</span>
        ) : !latest.length ? (
          <span className="dim">{state === 'loading' ? 'Connecting to event stream…' : 'No events'}</span>
        ) : (
          <Ticker list={latest} now={now} />
        )}
      </div>
    </footer>
  );
}

function Ticker({ list, now }: { list: IntelEvent[]; now: number }) {
  return (
    <div className="ticker">
      {list.slice(0, 3).map((e) => (
        <button key={e.id} className="tick" onClick={() => openEvent(e)} title={e.detail ?? e.title}>
          <span className="tick-sev" style={{ background: SEV_COLOR[e.severity] }} />
          <EntityIcon type={CATEGORY_ICON[e.category] ?? 'event'} size={12} />
          <span className="tick-t">{e.title}</span>
          <span className="tick-time mono">{fmtAgo(e.time * 1000, now)}</span>
        </button>
      ))}
    </div>
  );
}
