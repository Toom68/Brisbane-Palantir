import { useState } from 'react';
import { CatalogPanel } from '../components/CatalogPanel.tsx';
import { fmtNum } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, toMs } from '../lib/time.ts';
import { app, isActive, toggleLayer } from '../state/app.ts';
import { kpi } from '../state/kpi.ts';
import { useNow } from '../components/useNow.ts';

export function DataPanel() {
  const [tab, setTab] = useState<'catalog' | 'feeds'>('catalog');
  const n = useStore(app, (s) => s.catalog.length);
  const feeds = useStore(kpi, (s) => s.feeds);
  return (
    <>
      <div className="tabs">
        <button className={`tab ${tab === 'catalog' ? 'on' : ''}`} onClick={() => setTab('catalog')}>
          Catalog <span className="count">{fmtNum(n)}</span>
        </button>
        <button className={`tab ${tab === 'feeds' ? 'on' : ''}`} onClick={() => setTab('feeds')}>
          Live feeds <span className="count">{feeds?.length ?? ''}</span>
        </button>
      </div>
      {tab === 'catalog' ? <CatalogPanel /> : <FeedsTable />}
    </>
  );
}

function FeedsTable() {
  const feeds = useStore(kpi, (s) => s.feeds);
  const err = useStore(kpi, (s) => s.feedsError);
  const active = useStore(app, (s) => s.active);
  const now = useNow(15_000);
  if (!feeds) return <div className="empty">{err ? `Feed status unavailable: ${err}` : 'Loading feed status…'}</div>;
  return (
    <div className="panel-body scroll">
      <table className="feeds">
        <thead>
          <tr>
            <th />
            <th>Feed</th>
            <th className="r">Items</th>
            <th className="r">Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {feeds.map((f) => {
            const t = toMs(f.updated);
            const on = active.some((a) => a.id === f.id);
            return (
              <tr key={f.id} title={f.error ?? f.id}>
                <td>
                  <span className={`led ${f.ok === false ? 'bad' : 'ok'}`} />
                </td>
                <td>
                  <div>{f.title ?? f.id}</div>
                  <div className="dim mono" style={{ fontSize: 10 }}>
                    {f.id}
                    {f.error ? ` · ${f.error}` : ''}
                  </div>
                </td>
                <td className="r mono">{fmtNum(f.count)}</td>
                <td className="r mono dim">{t ? fmtAgo(t, now) : '—'}</td>
                <td>
                  <button className={`btn ${on ? 'on' : ''}`} onClick={() => toggleLayer(f.id, !isActive(f.id))}>
                    {on ? 'On map' : 'Show'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
