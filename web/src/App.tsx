import { lazy, Suspense, useEffect, useState } from 'react';
import { useStore } from './lib/store.ts';
import { app, select } from './state/app.ts';
import { loadCatalog } from './state/catalog.ts';
import { startKpiPolling } from './state/kpi.ts';
import { restore, startPersistence } from './state/persist.ts';
import { Inspector } from './components/Inspector.tsx';
import { LeftPanel } from './components/LeftPanel.tsx';
import { MapView } from './components/MapView.tsx';
import { StatusBar } from './components/StatusBar.tsx';
import { TopBar } from './components/TopBar.tsx';

const TablePanel = lazy(() => import('./components/TablePanel.tsx'));

export function App() {
  const [view] = useState(() => {
    const v = restore();
    startPersistence();
    return v;
  });
  const table = useStore(app, (s) => s.table);

  useEffect(() => {
    loadCatalog();
    startKpiPolling();
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const typing = el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA';
      if (e.key === 'Escape' && !typing) {
        const s = app.get();
        if (s.selection) select(null);
        else if (s.table) app.set({ table: null });
      } else if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'l') app.set({ leftTab: 'layers', leftOpen: true });
        else if (e.key === 't') app.set({ leftTab: 'transit', leftOpen: true });
        else if (e.key === 'a') app.set({ leftTab: 'alerts', leftOpen: true });
        else if (e.key === '[') app.set({ leftOpen: !app.get().leftOpen });
        else if (e.key === 'f' && app.get().selection?.type === 'vehicle') app.set({ following: !app.get().following });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <TopBar />
      <div className="workspace">
        <LeftPanel />
        <div className="center">
          <MapView view={view} />
          {table && (
            <Suspense fallback={null}>
              <TablePanel />
            </Suspense>
          )}
        </div>
        <Inspector />
      </div>
      <StatusBar />
    </div>
  );
}
