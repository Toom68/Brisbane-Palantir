import { useStore } from '../lib/store.ts';
import { fmtDate, fmtHMS } from '../lib/time.ts';
import { useNow } from '../components/useNow.ts';
import { LogoMark } from '../components/Icon.tsx';
import { app, type AppView } from '../state/app.ts';
import { cases } from '../state/cases.ts';
import { fusion } from '../state/fusion.ts';
import { kpi } from '../state/kpi.ts';
import { transit } from '../state/transit.ts';
import { openOmnibox } from '../state/ui.ts';
import { fmtNum } from '../lib/format.ts';

const TITLES: Record<AppView, string> = {
  map: 'Geospatial Operations',
  brief: 'Situation Report',
  events: 'Event Stream',
  graph: 'Link Analysis',
  cases: 'Investigations',
  data: 'Data Sources',
};

export function ClassBanner() {
  return <div className="class-banner">UNCLASSIFIED // OPEN SOURCE INTELLIGENCE // BRISBANE</div>;
}

export function TopBar() {
  const view = useStore(app, (s) => s.view);
  const caseName = useStore(cases, (s) => s.cases.find((c) => c.id === s.activeId)?.name);
  const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);
  return (
    <header className="topbar">
      <div className="brand">
        <LogoMark />
        <span className="brand-name">
          BRISBANE <b>SENTINEL</b>
        </span>
      </div>
      <div className="crumb">
        <span className="crumb-ws" title="Workspace">
          SEQ-OPS
        </span>
        <span className="crumb-sep">/</span>
        <span className="crumb-app">{TITLES[view]}</span>
        {caseName && (
          <>
            <span className="crumb-sep">/</span>
            <span className="crumb-case" title="Active investigation">
              {caseName}
            </span>
          </>
        )}
      </div>
      <button className="omni-trigger" onClick={() => openOmnibox()} title="Search entities & run commands">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10Zm4-1 3.5 3.5" />
        </svg>
        <span className="ph">Search entities, places, commands…</span>
        <span className="kbd">{isMac ? '⌘' : 'Ctrl'} K</span>
      </button>
      <span className="grow" />
      <SystemStatus />
      <Operator />
      <Clock />
    </header>
  );
}

function SystemStatus() {
  const vstate = useStore(transit, (s) => s.vehiclesState);
  const nveh = useStore(transit, (s) => s.counts.total);
  const fstatus = useStore(fusion, (s) => s.status);
  const evState = useStore(fusion, (s) => s.eventsState);
  const nev = useStore(fusion, (s) => s.events.length);
  const feeds = useStore(kpi, (s) => s.feeds);
  const catalogState = useStore(app, (s) => s.catalogState);
  const bad = feeds?.filter((f) => f.ok === false).length ?? 0;
  const items: { k: string; v: string; st: 'ok' | 'warn' | 'bad' | 'off'; title: string }[] = [
    { k: 'GTFS-RT', v: vstate === 'ready' ? fmtNum(nveh) : vstate.toUpperCase(), st: vstate === 'ready' ? 'ok' : vstate === 'error' ? 'bad' : 'off', title: 'TransLink realtime vehicle feed' },
    {
      k: 'FUSION',
      v: fstatus === 'mock' ? 'DEV MOCK' : evState === 'ready' ? `${fmtNum(nev)} EVT` : fstatus.toUpperCase(),
      st: fstatus === 'live' && evState === 'ready' ? 'ok' : fstatus === 'mock' ? 'warn' : fstatus === 'down' || evState === 'error' ? 'bad' : 'off',
      title: 'Fusion / ontology service',
    },
    { k: 'FEEDS', v: feeds ? `${feeds.length - bad}/${feeds.length}` : '…', st: !feeds ? 'off' : bad ? 'warn' : 'ok', title: 'Live feed health' },
    { k: 'CATALOG', v: catalogState === 'ready' ? 'OK' : catalogState.toUpperCase(), st: catalogState === 'ready' ? 'ok' : catalogState === 'error' ? 'bad' : 'off', title: 'Layer catalog' },
  ];
  return (
    <div className="sys">
      {items.map((i) => (
        <div key={i.k} className={`sys-i ${i.st}`} title={i.title}>
          <span className="led" />
          <span className="k">{i.k}</span>
          <span className="v">{i.v}</span>
        </div>
      ))}
    </div>
  );
}

function Operator() {
  return (
    <div className="operator" title="Operator session">
      <span className="op-avatar">A1</span>
      <div className="op-meta">
        <div className="op-name">ANALYST-01</div>
        <div className="op-role">OSINT · READ-ONLY</div>
      </div>
    </div>
  );
}

function Clock() {
  const now = useNow(1000);
  return (
    <div className="clock" title="Brisbane time (AEST, UTC+10)">
      <div className="clock-time">{fmtHMS(now)}</div>
      <div className="clock-date">{fmtDate(now)} · AEST</div>
    </div>
  );
}
