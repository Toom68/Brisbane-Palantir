import { useCallback, useMemo } from 'react';
import { EntityIcon } from '../components/EntityIcon.tsx';
import { useNow } from '../components/useNow.ts';
import { VirtualList } from '../components/VirtualList.tsx';
import { CATEGORIES, CATEGORY_ICON, SEV_COLOR, SEVERITIES } from '../lib/entity.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, fmtHM } from '../lib/time.ts';
import { activeTarget, dossiers } from '../state/dossier.ts';
import { filteredEvents, fusion, setFilter } from '../state/fusion.ts';
import { openEvent } from '../state/nav.ts';
import { aois } from '../state/aoi.ts';
import type { IntelEvent } from '../types.ts';

function toggle<T>(s: Set<T>, v: T) {
  const n = new Set(s);
  if (n.has(v)) n.delete(v);
  else n.add(v);
  return n;
}

export function EventsPanel() {
  const events = useStore(fusion, (s) => s.events);
  const filter = useStore(fusion, (s) => s.filter);
  const state = useStore(fusion, (s) => s.eventsState);
  const err = useStore(fusion, (s) => s.eventsError);
  const fresh = useStore(fusion, (s) => s.fresh);
  const hits = useStore(fusion, (s) => s.aoiHits);
  const showOnMap = useStore(fusion, (s) => s.showOnMap);
  const aoiList = useStore(aois, (s) => s.list);
  const sel = useStore(dossiers, () => {
    const t = activeTarget();
    return t?.kind === 'event' ? t.event.id : null;
  });
  const now = useNow(15_000);
  const list = useMemo(() => filteredEvents({ ...fusion.get(), events, filter }), [events, filter]);
  const sevCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of filteredEvents({ ...fusion.get(), events, filter: { ...filter, severities: new Set() } })) c[e.severity] = (c[e.severity] ?? 0) + 1;
    return c;
  }, [events, filter]);
  const catCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const e of filteredEvents({ ...fusion.get(), events, filter: { ...filter, categories: new Set() } })) c[e.category] = (c[e.category] ?? 0) + 1;
    return c;
  }, [events, filter]);
  const watched = aoiList.filter((a) => a.watch);

  const render = useCallback(
    (e: IntelEvent) => (
      <div className={`ev-row ${sel === e.id ? 'on' : ''} ${fresh.has(e.id) ? 'fresh' : ''} ${e.active === false ? 'ended' : ''}`} onClick={() => openEvent(e)} style={{ ['--sev' as string]: SEV_COLOR[e.severity] }}>
        <span className="ev-bar" />
        <span className="ev-time mono">
          {fmtHM(e.time * 1000)}
          <small>{fmtAgo(e.time * 1000, now)}</small>
        </span>
        <span className="ev-body">
          <span className="ev-title">
            <EntityIcon type={CATEGORY_ICON[e.category] ?? 'event'} size={12} />
            {e.title}
          </span>
          <span className="ev-meta">
            <span className="ev-sev">{e.severity.toUpperCase()}</span>
            <span>{e.category}</span>
            <span>{e.source}</span>
            {hits.has(e.id) && <span className="ev-aoi">AOI {aoiList.find((a) => a.id === hits.get(e.id)![0])?.name}</span>}
            {e.active === false && <span className="ev-ended">ENDED</span>}
            {e.lon == null && <span className="dim">no location</span>}
          </span>
        </span>
      </div>
    ),
    [sel, fresh, hits, aoiList, now],
  );

  return (
    <div className="panel-body">
      <div className="search-row">
        <input className="input" placeholder="Filter events — text, source, entity…" value={filter.q} onChange={(e) => setFilter({ q: e.target.value })} />
      </div>
      <div className="chips">
        {SEVERITIES.map((s) => (
          <button
            key={s}
            className={`chip sev ${filter.severities.has(s) ? 'on' : ''}`}
            style={{ ['--sev' as string]: SEV_COLOR[s] }}
            onClick={() => setFilter({ severities: toggle(filter.severities, s) })}
          >
            <i className="sev-dot" />
            {s} <span className="n">{sevCounts[s] ?? 0}</span>
          </button>
        ))}
      </div>
      <div className="chips">
        {CATEGORIES.filter((c) => catCounts[c]).map((c) => (
          <button key={c} className={`chip ${filter.categories.has(c) ? 'on' : ''}`} onClick={() => setFilter({ categories: toggle(filter.categories, c) })}>
            <EntityIcon type={CATEGORY_ICON[c] ?? 'event'} size={11} />
            {c} <span className="n">{catCounts[c]}</span>
          </button>
        ))}
      </div>
      <div className="section-title">
        <span className={`live-dot ${state === 'ready' ? '' : state === 'error' ? 'bad' : 'off'}`} />
        <span className="grow">Live stream {filter.range ? '· time-filtered' : '· last 24 h'}</span>
        <span className="mono">
          {list.length}/{events.length}
        </span>
        <button className={`btn ${showOnMap ? 'on' : ''}`} onClick={() => fusion.set({ showOnMap: !showOnMap })} title="Show events on the map">
          Map
        </button>
        {(filter.q || filter.severities.size || filter.categories.size || filter.range) && (
          <button className="btn" onClick={() => setFilter({ q: '', severities: new Set(), categories: new Set(), range: null })}>
            Reset
          </button>
        )}
      </div>
      {watched.length > 0 && (
        <div className="hint" style={{ paddingTop: 0 }}>
          Watching {watched.map((a) => a.name).join(', ')} — new events inside raise alerts.
        </div>
      )}
      {state === 'loading' && !events.length ? (
        <div className="empty">
          <span className="spinner" style={{ display: 'inline-block' }} /> Connecting to event stream…
        </div>
      ) : state === 'error' && !events.length ? (
        <div className="empty">Event stream unavailable: {err}</div>
      ) : !list.length ? (
        <div className="empty">No events match the current filters.</div>
      ) : (
        <VirtualList className="catalog-list" items={list} height={() => 54} getKey={(e) => e.id} render={render} />
      )}
    </div>
  );
}
