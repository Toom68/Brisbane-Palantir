import { lazy, Suspense, useEffect, useState } from 'react';
import { BriefApp } from './apps/BriefApp.tsx';
import { DataPanel } from './apps/DataApp.tsx';
import { EventsPanel } from './apps/EventsApp.tsx';
import { MapPanel } from './apps/MapApp.tsx';
import { MapView } from './components/MapView.tsx';
import { DossierDock } from './dossier/DossierDock.tsx';
import { useStore } from './lib/store.ts';
import { ContextMenu } from './shell/ContextMenu.tsx';
import { EventStrip } from './shell/EventStrip.tsx';
import { Omnibox } from './shell/Omnibox.tsx';
import { Rail } from './shell/Rail.tsx';
import { Toasts } from './shell/Toasts.tsx';
import { ClassBanner, TopBar } from './shell/TopBar.tsx';
import { app, PANEL_APPS, setView, type AppView } from './state/app.ts';
import { loadCatalog } from './state/catalog.ts';
import { closeTab, dossiers, go } from './state/dossier.ts';
import { startFusion } from './state/fusion.ts';
import { startKpiPolling } from './state/kpi.ts';
import { initNav } from './state/nav.ts';
import { restore, startPersistence } from './state/persist.ts';
import { openOmnibox, ui } from './state/ui.ts';

const TablePanel = lazy(() => import('./components/TablePanel.tsx'));
const GraphApp = lazy(() => import('./apps/GraphApp.tsx'));
const CasesApp = lazy(() => import('./apps/CasesApp.tsx'));

const KEY_APPS: Record<string, AppView> = { '1': 'brief', '2': 'map', '3': 'events', '4': 'graph', '5': 'cases', '6': 'data' };

export function App() {
  const [view0] = useState(() => {
    const v = restore();
    startPersistence();
    initNav();
    return v;
  });
  const view = useStore(app, (s) => s.view);
  const leftOpen = useStore(app, (s) => s.leftOpen);
  const table = useStore(app, (s) => s.table);
  const panelApp = PANEL_APPS.includes(view);

  useEffect(() => {
    loadCatalog();
    startKpiPolling();
    startFusion();
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.tagName === 'SELECT' || el?.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (ui.get().omnibox) ui.set({ omnibox: false });
        else openOmnibox();
        return;
      }
      if (ui.get().omnibox || typing) return;
      if (e.key === 'Escape') {
        if (ui.get().contextMenu) return ui.set({ contextMenu: null });
        if (ui.get().draw) return;
        const s = dossiers.get();
        if (s.active) return closeTab(s.active);
        if (app.get().table) return app.set({ table: null });
        return;
      }
      if (e.altKey && e.key === 'ArrowLeft') return go(-1);
      if (e.altKey && e.key === 'ArrowRight') return go(1);
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (KEY_APPS[e.key]) return setView(KEY_APPS[e.key]);
      if (e.key === '/') {
        e.preventDefault();
        return openOmnibox();
      }
      if (e.key === '>') {
        e.preventDefault();
        return openOmnibox('>');
      }
      if (e.key === '[') return app.set({ leftOpen: !app.get().leftOpen });
      if (e.key === 'f' && app.get().selection?.type === 'vehicle') return app.set({ following: !app.get().following });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <ClassBanner />
      <TopBar />
      <div className="main">
        <Rail />
        <div className="stage">
          <div className="stage-top">
            <MapView view={view0} />
            {panelApp && (
              <aside className={`panel left ${view === 'events' ? 'wide' : ''} ${leftOpen ? '' : 'collapsed'}`}>
                {leftOpen && (view === 'map' ? <MapPanel /> : view === 'events' ? <EventsPanel /> : <DataPanel />)}
                <button className="collapse-btn" onClick={() => app.set({ leftOpen: !leftOpen })} title={leftOpen ? 'Collapse panel ([)' : 'Expand panel ([)'}>
                  {leftOpen ? '◂' : '▸'}
                </button>
              </aside>
            )}
            {view === 'brief' && <BriefApp />}
            <Suspense fallback={<div className="app-full"><div className="empty">Loading…</div></div>}>
              {view === 'graph' && <GraphApp />}
              {view === 'cases' && <CasesApp />}
            </Suspense>
          </div>
          {table && panelApp && (
            <Suspense fallback={null}>
              <TablePanel />
            </Suspense>
          )}
        </div>
        <DossierDock />
      </div>
      <EventStrip />
      <Omnibox />
      <ContextMenu />
      <Toasts />
    </div>
  );
}
