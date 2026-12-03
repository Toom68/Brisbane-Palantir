import { useStore } from '../lib/store.ts';
import { app, setView, type AppView } from '../state/app.ts';
import { cases } from '../state/cases.ts';
import { fusion } from '../state/fusion.ts';

const APPS: { id: AppView; label: string; key: string; d: string }[] = [
  { id: 'brief', label: 'Brief', key: '1', d: 'M3 2.5h7l3 3v8H3zM10 2.5v3h3M5.5 8h5M5.5 10.5h5M5.5 5.5h2' },
  { id: 'map', label: 'Map', key: '2', d: 'M2 4l4-1.5 4 1.5 4-1.5v9.5l-4 1.5-4-1.5-4 1.5V4ZM6 2.5v9.5M10 4v9.5' },
  { id: 'events', label: 'Events', key: '3', d: 'M1.5 8h3l1.5-4 2.5 8 2-5 1 1h3' },
  { id: 'graph', label: 'Graph', key: '4', d: 'M4 4.5a1.5 1.5 0 1 0 0-.01M12 3.5a1.5 1.5 0 1 0 0-.01M11 12.5a1.5 1.5 0 1 0 0-.01M4.5 12a1.5 1.5 0 1 0 0-.01M5.3 4.2l5.3-.6M4.2 6v4.5M5.8 12.3l3.8.3M11.7 5l-.5 6' },
  { id: 'cases', label: 'Cases', key: '5', d: 'M2.5 4.5h11v9h-11zM5.5 4.5v-2h5v2M2.5 8h11M7 8v1.5h2V8' },
  { id: 'data', label: 'Data', key: '6', d: 'M8 2c3 0 5.5.9 5.5 2s-2.5 2-5.5 2-5.5-.9-5.5-2S5 2 8 2ZM2.5 4v8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2V4M2.5 8c0 1.1 2.5 2 5.5 2s5.5-.9 5.5-2' },
];

export function Rail() {
  const view = useStore(app, (s) => s.view);
  const nHigh = useStore(fusion, (s) => s.events.filter((e) => e.severity === 'critical' || e.severity === 'high').length);
  const nCase = useStore(cases, (s) => s.cases.find((c) => c.id === s.activeId)?.entities.length ?? 0);
  return (
    <nav className="rail" aria-label="Applications">
      {APPS.map((a) => (
        <button key={a.id} className={`rail-btn ${view === a.id ? 'on' : ''}`} onClick={() => setView(a.id)} title={`${a.label}  (${a.key})`}>
          <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
            <path d={a.d} />
          </svg>
          <span className="rail-label">{a.label}</span>
          {a.id === 'events' && nHigh > 0 && <span className="rail-badge sev-high">{nHigh > 99 ? '99+' : nHigh}</span>}
          {a.id === 'cases' && nCase > 0 && <span className="rail-badge">{nCase}</span>}
        </button>
      ))}
    </nav>
  );
}
