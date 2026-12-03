import { useEffect, useMemo, useState } from 'react';
import { EntityIcon, TypeGlyph } from '../components/EntityIcon.tsx';
import { PropsTable } from '../components/PropsTable.tsx';
import { useNow } from '../components/useNow.ts';
import { CATEGORY_ICON, entityKey, hasCoords, maxSeverity, SEV_COLOR, TYPE_COLOR, TYPE_LABEL } from '../lib/entity.ts';
import { fmtCoord, humanizeKey, isImageUrl } from '../lib/format.ts';
import { toMGRS } from '../lib/mgrs.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, fmtDateTime } from '../lib/time.ts';
import { mapCtl } from '../map/controller.ts';
import { bboxOf, fmtDistance } from '../map/geo.ts';
import { layerManager } from '../map/layerManager.ts';
import { transitCtl } from '../map/transit.ts';
import { aois, removeAoi, runAoiReport, updateAoi } from '../state/aoi.ts';
import { app, isActive, openTable, setView, toggleLayer } from '../state/app.ts';
import { addToCase } from '../state/cases.ts';
import {
  activateTab,
  closeAll,
  closeTab,
  dossierData,
  dossiers,
  go,
  goTo,
  loadDossier,
  targetKey,
  targetTitle,
  type DossierTarget,
} from '../state/dossier.ts';
import { analyzeCircle, flyTo, openEntity, openPlace } from '../state/nav.ts';
import { pushToast } from '../state/toasts.ts';
import type { Dossier, EntityRef, IntelEvent } from '../types.ts';
import { EntityRow, EventList, LinksSection, MetricTiles, SectionRows, SevChip, TypeBadge } from './parts.tsx';
import { StopDepartures } from './StopDepartures.tsx';
import { VehicleLive } from './VehicleLive.tsx';

function targetIcon(t: DossierTarget): string {
  return t.kind === 'entity' ? t.ref.type : t.kind === 'place' ? 'place' : t.kind === 'aoi' ? 'aoi' : 'event';
}

export function DossierDock() {
  const tabs = useStore(dossiers, (s) => s.tabs);
  const active = useStore(dossiers, (s) => s.active);
  const [collapsed, setCollapsed] = useState(false);
  const tab = tabs.find((t) => t.id === active);
  if (!tabs.length) return null;
  if (collapsed)
    return (
      <aside className="dock collapsed">
        <button className="dock-expand" onClick={() => setCollapsed(false)} title="Expand dossiers">
          ‹ <span>DOSSIERS · {tabs.length}</span>
        </button>
      </aside>
    );
  const target = tab?.history[tab.index];
  return (
    <aside className="dock">
      <div className="dock-tabs">
        {tabs.map((t) => {
          const cur = t.history[t.index];
          return (
            <div key={t.id} className={`dock-tab ${t.id === active ? 'on' : ''}`} onClick={() => activateTab(t.id)} title={targetTitle(cur)}>
              <EntityIcon type={targetIcon(cur)} size={12} color={cur.kind === 'entity' ? TYPE_COLOR[cur.ref.type] : undefined} />
              <span className="dock-tab-t">{targetTitle(cur)}</span>
              <button
                className="dock-tab-x"
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                aria-label="Close tab"
              >
                ×
              </button>
            </div>
          );
        })}
        <span className="grow" />
        <button className="icon-btn" onClick={() => setCollapsed(true)} title="Collapse">
          ›
        </button>
        <button className="icon-btn" onClick={closeAll} title="Close all dossiers">
          ×
        </button>
      </div>
      {tab && tab.history.length > 1 && (
        <div className="crumbs">
          <button className="icon-btn" disabled={tab.index === 0} onClick={() => go(-1)} title="Back (Alt+←)">
            ‹
          </button>
          <button className="icon-btn" disabled={tab.index >= tab.history.length - 1} onClick={() => go(1)} title="Forward (Alt+→)">
            ›
          </button>
          <div className="crumb-trail">
            {tab.history.map((h, i) => (
              <span key={i} className={`crumb-i ${i === tab.index ? 'on' : ''}`} onClick={() => goTo(i)} title={targetTitle(h)}>
                {i > 0 && <span className="crumb-arrow">›</span>}
                <EntityIcon type={targetIcon(h)} size={10} />
                <span className="crumb-t">{targetTitle(h)}</span>
              </span>
            ))}
          </div>
        </div>
      )}
      {target && <TargetView key={targetKey(target)} target={target} />}
    </aside>
  );
}

function TargetView({ target }: { target: DossierTarget }) {
  if (target.kind === 'aoi') return <AoiView aoiId={target.aoiId} />;
  if (target.kind === 'event') return <EventView e={target.event} />;
  return <EntityView target={target} />;
}

// ---------------- entity / place ----------------

function useDossier(target: DossierTarget, refreshMs: number) {
  const key = targetKey(target);
  const data = useStore(dossierData, (s) => s.map.get(key));
  useEffect(() => {
    loadDossier(target);
    const t = setInterval(() => loadDossier(target, true), refreshMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshMs]);
  return data;
}

function EntityView({ target }: { target: Extract<DossierTarget, { kind: 'entity' } | { kind: 'place' }> }) {
  const ref: EntityRef =
    target.kind === 'entity'
      ? target.ref
      : { type: 'place', id: `${target.lon.toFixed(5)},${target.lat.toFixed(5)}`, title: `Location ${target.lat.toFixed(4)}, ${target.lon.toFixed(4)}`, lon: target.lon, lat: target.lat };
  const live = ref.type === 'vehicle' || ref.type === 'aircraft';
  const data = useDossier(target, live ? 15_000 : 60_000);
  const following = useStore(app, (s) => s.following);
  const catalogById = useStore(app, (s) => s.catalogById);
  const now = useNow(15_000);
  const d: Dossier | undefined = data?.dossier;
  const ent: EntityRef = d?.entity ? { ...ref, ...stripUndef(d.entity) } : ref;
  const pos: [number, number] | null =
    ref.type === 'vehicle' ? (transitCtl.getPosition(ref.id) ?? (hasCoords(ent) ? [ent.lon, ent.lat] : null)) : hasCoords(ent) ? [ent.lon, ent.lat] : null;
  const sev = maxSeverity([...(d?.metrics ?? []), ...(d?.events ?? []).slice(0, 5)]);
  const layerId = ent.layerId ?? (target.kind === 'entity' ? target.ref.layerId : undefined);
  const entry = layerId ? catalogById.get(layerId) : undefined;
  const props = useMemo(() => {
    const local = target.kind === 'entity' ? target.props : undefined;
    const merged: Record<string, unknown> = { ...(d?.properties ?? {}) };
    if (data?.local || !Object.keys(merged).length) Object.assign(merged, local ?? {});
    return merged;
  }, [d, data?.local, target]);
  const imageUrl = useMemo(() => {
    for (const [k, v] of Object.entries(props)) if (isImageUrl(k, v)) return String(v);
    return null;
  }, [props]);
  const geometry = target.kind === 'entity' ? (target.props?.__geometry as Parameters<typeof bboxOf>[0] | undefined) : undefined;

  const locate = () => {
    if (ref.type === 'vehicle') {
      transitCtl.selectVehicle(ref.id, following);
      if (pos) flyTo(pos[0], pos[1], 15);
    } else if (geometry && geometry.type !== 'Point') {
      const b = bboxOf(geometry);
      if (b) mapCtl.map.fitBounds(b, { padding: 80, maxZoom: 17, duration: 900 });
    } else if (pos) flyTo(pos[0], pos[1], ref.type === 'suburb' ? 13 : 16);
    if (!['map', 'events', 'data'].includes(app.get().view)) setView('map');
  };
  const copy = () => {
    if (!pos) return;
    const s = `${pos[1].toFixed(6)}, ${pos[0].toFixed(6)}`;
    navigator.clipboard?.writeText(s);
    pushToast({ title: 'Coordinates copied', sub: `${s} · ${toMGRS(pos[1], pos[0])}`, severity: 'info' }, 2500);
  };
  const openSource = () => {
    if (!layerId) return;
    if (!isActive(layerId)) toggleLayer(layerId, true);
    if (entry?.kind === 'table' || (entry && entry.geometry === 'none')) openTable(layerId, 'records');
    else setTimeout(() => (layerManager.getData(layerId) ? openTable(layerId, 'features') : entry?.recordsUrl ? openTable(layerId, 'records') : null), 600);
  };
  const graph = () => {
    addToCase(ent);
    setView('graph');
  };

  return (
    <div className="dossier">
      <div className="d-head" style={{ ['--tc' as string]: TYPE_COLOR[ent.type] ?? '#64748b' }}>
        <TypeGlyph type={ent.type === 'vehicle' ? (transitCtl.getVehicle(ent.id)?.mode ?? 'vehicle') : ent.type} color={TYPE_COLOR[ent.type]} size={34} />
        <div className="grow">
          <div className="d-kicker">
            <TypeBadge type={ent.type} />
            {sev && <SevChip s={sev} small />}
            {data?.local && (
              <span className="local-badge" title={`Fusion could not resolve this entity (${data.error ?? 'unavailable'}); showing source attributes`}>
                LOCAL
              </span>
            )}
            {data?.state === 'loading' && <span className="spinner" />}
          </div>
          <div className="d-title">{ent.title || ent.id}</div>
          {ent.subtitle && <div className="d-sub">{ent.subtitle}</div>}
          <div className="d-id mono" title="Entity id">
            {ent.type.toUpperCase()}:{ent.id}
          </div>
        </div>
      </div>
      <div className="d-actions">
        {ref.type === 'vehicle' && (
          <button className={`btn amber ${following ? 'on' : ''}`} onClick={() => app.set({ following: !following })} title="Follow on map (F)">
            <EntityIcon type="event" size={12} /> {following ? 'Tracking' : 'Track'}
          </button>
        )}
        <button className="btn" onClick={locate} disabled={!pos && !geometry} title="Locate on map">
          <EntityIcon type="place" size={12} /> Locate
        </button>
        <button className="btn" onClick={() => addToCase(ent)} title="Add to active investigation">
          + Case
        </button>
        <button className="btn" onClick={graph} title="Add to case and open link analysis">
          <EntityIcon type="route" size={12} /> Graph
        </button>
        {pos && (
          <button className="btn" onClick={copy} title="Copy coordinates">
            Copy
          </button>
        )}
        {pos && ref.type !== 'place' && (
          <button className="btn" onClick={() => openPlace(pos[0], pos[1], 400)} title="What else is here?">
            Nearby
          </button>
        )}
        {pos && (
          <button className="btn" onClick={() => analyzeCircle(pos, 500)} title="Analyse a 500 m area around this entity">
            AOI 500 m
          </button>
        )}
        {layerId && !layerId.startsWith('transit:') && (
          <button className="btn" onClick={openSource} title={`Open source data: ${entry?.title ?? layerId}`}>
            Source data
          </button>
        )}
        {entry?.sourceUrl && (
          <a className="btn" href={entry.sourceUrl} target="_blank" rel="noreferrer" title="Publisher page">
            ↗
          </a>
        )}
      </div>
      <div className="d-body">
        {pos && (
          <div className="d-coords mono" onClick={copy} title="Click to copy">
            <span>{fmtCoord(pos[0], pos[1], 5)}</span>
            <span className="dim">{toMGRS(pos[1], pos[0])}</span>
          </div>
        )}
        {data?.state === 'error' && <div className="empty">Dossier unavailable: {data.error}</div>}
        {imageUrl && (
          <a className="d-img" href={imageUrl} target="_blank" rel="noreferrer" title="Open full image">
            <img src={imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
          </a>
        )}
        <MetricTiles metrics={d?.metrics} />
        {ref.type === 'vehicle' && <VehicleLive id={ref.id} />}
        {ref.type === 'stop' && <StopDepartures stopId={ref.id} />}
        {target.kind === 'entity' && target.picks && target.picks.length > 1 && <PicksSection picks={target.picks} current={entityKey(target.ref)} />}
        <LinksSection links={d?.links ?? []} title={ref.type === 'place' ? 'Entities here' : 'Linked entities'} />
        <EventList events={d?.events ?? []} now={now} />
        <SectionRows sections={d?.sections} />
        {Object.keys(props).filter((k) => !k.startsWith('__')).length > 0 && (
          <>
            <div className="d-section">
              <span>Properties</span>
              <span className="grow" />
              {entry && <span className="dim">{entry.source}</span>}
            </div>
            <PropsTable props={props} />
          </>
        )}
        {d && !d.links.length && !d.events.length && !Object.keys(props).length && <div className="empty">No further intelligence on this entity.</div>}
        <div className="d-foot mono">
          {d?.updated ? `UPDATED ${fmtAgo(d.updated * 1000, now).toUpperCase()}` : ''}
          {layerId ? ` · SRC ${layerId}` : ''}
        </div>
      </div>
    </div>
  );
}

function PicksSection({ picks, current }: { picks: NonNullable<Extract<DossierTarget, { kind: 'entity' }>['picks']>; current: string }) {
  return (
    <>
      <div className="d-section">
        <span>{picks.length} features at this point</span>
      </div>
      <div className="picks">
        {picks.map((p, i) => (
          <div
            key={i}
            className={`pick ${entityKey(p.ref) === current ? 'on' : ''}`}
            onClick={() => openEntity(p.ref, { props: p.props, picks, fly: false, pivot: true })}
            title={p.layerTitle}
          >
            <span className="swatch" style={{ background: p.color ?? TYPE_COLOR[p.ref.type] }} />
            <span className="pick-t">{p.ref.title}</span>
            <span className="pick-l">{p.layerTitle}</span>
          </div>
        ))}
      </div>
    </>
  );
}

function stripUndef<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v != null) (out as Record<string, unknown>)[k] = v;
  return out;
}

// ---------------- event ----------------

function EventView({ e }: { e: IntelEvent }) {
  const now = useNow(15_000);
  const near = hasCoords(e) ? ({ kind: 'place', lon: e.lon, lat: e.lat, radius: 400 } as const) : null;
  const nearData = useStore(dossierData, (s) => (near ? s.map.get(targetKey(near)) : undefined));
  useEffect(() => {
    if (near) loadDossier(near);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [e.id]);
  const pos: [number, number] | null = hasCoords(e) ? [e.lon, e.lat] : null;
  return (
    <div className="dossier">
      <div className="d-head" style={{ ['--tc' as string]: SEV_COLOR[e.severity] }}>
        <TypeGlyph type={CATEGORY_ICON[e.category] ?? 'event'} color={SEV_COLOR[e.severity]} size={34} />
        <div className="grow">
          <div className="d-kicker">
            <span className="type-badge" style={{ ['--tc' as string]: '#94a3b8' }}>
              EVENT · {e.category.toUpperCase()}
            </span>
            <SevChip s={e.severity} small />
          </div>
          <div className="d-title">{e.title}</div>
          <div className="d-sub">
            {e.source} · {fmtDateTime(e.time * 1000)} ({fmtAgo(e.time * 1000, now)})
          </div>
          <div className="d-id mono">EVENT:{e.id}</div>
        </div>
      </div>
      <div className="d-actions">
        <button className="btn" disabled={!pos} onClick={() => pos && (flyTo(pos[0], pos[1], 15), !['map', 'events', 'data'].includes(app.get().view) && setView('map'))}>
          <EntityIcon type="place" size={12} /> Locate
        </button>
        {e.entity && (
          <button className="btn" onClick={() => addToCase(e.entity!)}>
            + Case
          </button>
        )}
        {pos && (
          <button className="btn" onClick={() => analyzeCircle(pos, 500)}>
            AOI 500 m
          </button>
        )}
      </div>
      <div className="d-body">
        {pos && (
          <div className="d-coords mono">
            <span>{fmtCoord(pos[0], pos[1], 5)}</span>
            <span className="dim">{toMGRS(pos[1], pos[0])}</span>
          </div>
        )}
        {e.detail && <div className="d-text">{e.detail}</div>}
        {e.entity && (
          <>
            <div className="d-section">
              <span>Primary entity</span>
            </div>
            <EntityRow entity={e.entity} />
          </>
        )}
        {near && nearData?.state === 'loading' && <div className="empty">Correlating nearby entities…</div>}
        <LinksSection links={(nearData?.dossier?.links ?? []).filter((l) => !e.entity || entityKey(l.entity) !== entityKey(e.entity))} title="Within 400 m" />
        <EventList events={(nearData?.dossier?.events ?? []).filter((x) => x.id !== e.id)} title="Other events nearby" now={now} />
      </div>
    </div>
  );
}

// ---------------- AOI ----------------

const COUNT_TYPE: Record<string, EntityRef['type']> = {
  vehicles: 'vehicle',
  stops: 'stop',
  stations: 'stop',
  incidents: 'incident',
  roadworks: 'incident',
  cameras: 'camera',
  aircraft: 'aircraft',
  outages: 'outage',
  'planned-outages': 'outage',
  fires: 'fire',
  'weather-stations': 'weather-station',
  places: 'place',
  suburbs: 'suburb',
};
const countType = (k: string): EntityRef['type'] => COUNT_TYPE[k] ?? ((k in TYPE_COLOR ? k : 'feature') as EntityRef['type']);

function AoiView({ aoiId }: { aoiId: string }) {
  const aoi = useStore(aois, (s) => s.list.find((a) => a.id === aoiId));
  const rep = useStore(aois, (s) => s.reports[aoiId]);
  const now = useNow(15_000);
  const [name, setName] = useState(aoi?.name ?? '');
  useEffect(() => {
    if (aoi && !rep) runAoiReport(aoi);
  }, [aoi, rep]);
  if (!aoi) return <div className="empty">AOI deleted.</div>;
  const r = rep?.report;
  const zoom = () => {
    const b = bboxOf({ type: 'Polygon', coordinates: [aoi.polygon] });
    if (b) mapCtl.map.fitBounds(b, { padding: 60, duration: 800 });
    if (!['map', 'events', 'data'].includes(app.get().view)) setView('map');
  };
  const counts = Object.entries(r?.counts ?? {})
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);
  const maxCount = Math.max(1, ...counts.map((c) => c[1]));
  const byType = new Map<string, EntityRef[]>();
  for (const e of r?.entities ?? []) {
    if (!byType.has(e.type)) byType.set(e.type, []);
    byType.get(e.type)!.push(e);
  }
  return (
    <div className="dossier">
      <div className="d-head" style={{ ['--tc' as string]: aoi.watch ? '#f59e0b' : '#3d8bfd' }}>
        <TypeGlyph type="aoi" color={aoi.watch ? '#f59e0b' : '#3d8bfd'} size={34} />
        <div className="grow">
          <div className="d-kicker">
            <span className="type-badge" style={{ ['--tc' as string]: '#3d8bfd' }}>
              AOI · {aoi.shape.toUpperCase()}
            </span>
            {aoi.watch && <span className="sev-chip sm" style={{ ['--sev' as string]: '#f59e0b' }}>WATCHED</span>}
            {rep?.state === 'loading' && <span className="spinner" />}
          </div>
          <input className="d-title-input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && updateAoi(aoi.id, { name: name.trim() })} />
          <div className="d-sub">
            {aoi.radiusM ? `Radius ${fmtDistance(aoi.radiusM)} · ` : ''}
            {aoi.polygon.length - 1} vertices · created {fmtAgo(aoi.created, now)}
          </div>
        </div>
      </div>
      <div className="d-actions">
        <button className="btn" onClick={zoom}>
          <EntityIcon type="place" size={12} /> Zoom to
        </button>
        <button className={`btn amber ${aoi.watch ? 'on' : ''}`} onClick={() => updateAoi(aoi.id, { watch: !aoi.watch })} title="Alert on new events inside this area">
          {aoi.watch ? 'Watching' : 'Watch'}
        </button>
        <button className="btn" onClick={() => runAoiReport(aoi, true)}>
          Refresh
        </button>
        <button
          className="btn"
          onClick={() => {
            removeAoi(aoi.id);
          }}
        >
          Delete
        </button>
      </div>
      <div className="d-body">
        {rep?.state === 'error' && <div className="empty">Area analysis failed: {rep.error}</div>}
        {!r && rep?.state === 'loading' && <div className="empty">Analysing area…</div>}
        {r && (
          <>
            <MetricTiles metrics={r.metrics} />
            {counts.length > 0 && (
              <>
                <div className="d-section">
                  <span>Composition</span>
                </div>
                <div className="bars">
                  {counts.map(([k, v]) => (
                    <div key={k} className="bar-row">
                      <span className="bar-k">{TYPE_LABEL[k as EntityRef['type']] ?? humanizeKey(k)}</span>
                      <span className="bar-track">
                        <span className="bar-fill" style={{ width: `${(v / maxCount) * 100}%`, background: TYPE_COLOR[countType(k)] ?? 'var(--accent)' }} />
                      </span>
                      <span className="bar-v mono">{v}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
            {r.suburbs?.length > 0 && (
              <>
                <div className="d-section">
                  <span>Suburbs</span>
                </div>
                <div className="chip-row">
                  {r.suburbs.map((s) => (
                    <button key={s.id} className="chip" onClick={() => openEntity(s, { pivot: true })}>
                      {s.title}
                    </button>
                  ))}
                </div>
              </>
            )}
            <EventList events={r.events ?? []} title="Events in area" now={now} />
            {[...byType.entries()].map(([t, list]) => (
              <div key={t}>
                <div className="d-section">
                  <span>{TYPE_LABEL[t as EntityRef['type']] ?? t}s</span>
                  <span className="grow" />
                  <span className="mono dim">{list.length}</span>
                </div>
                {list.slice(0, 15).map((e) => (
                  <EntityRow key={`${e.type}:${e.id}`} entity={e} />
                ))}
              </div>
            ))}
            <SectionRows sections={r.sections} />
          </>
        )}
      </div>
    </div>
  );
}
