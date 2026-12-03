import { useMemo, useState } from 'react';
import { EntityIcon } from '../components/EntityIcon.tsx';
import { CATEGORY_ICON, SEV_COLOR, TYPE_COLOR, TYPE_LABEL } from '../lib/entity.ts';
import { fmtNum, humanizeKey } from '../lib/format.ts';
import { fmtAgo, fmtHM } from '../lib/time.ts';
import { fmtDistance } from '../map/geo.ts';
import { openEntity, openEvent } from '../state/nav.ts';
import type { EntityLink, EntityRef, IntelEvent, Severity } from '../types.ts';

export function SevChip({ s, small }: { s: Severity; small?: boolean }) {
  return (
    <span className={`sev-chip ${small ? 'sm' : ''}`} style={{ ['--sev' as string]: SEV_COLOR[s] }}>
      {s.toUpperCase()}
    </span>
  );
}

export function TypeBadge({ type }: { type: EntityRef['type'] }) {
  return (
    <span className="type-badge" style={{ ['--tc' as string]: TYPE_COLOR[type] ?? '#64748b' }}>
      {TYPE_LABEL[type] ?? type}
    </span>
  );
}

export function MetricTiles({ metrics }: { metrics?: { label: string; value: string | number; unit?: string; severity?: Severity }[] }) {
  if (!metrics?.length) return null;
  return (
    <div className="metric-tiles">
      {metrics.slice(0, 8).map((m, i) => (
        <div key={i} className="mtile" style={m.severity ? { ['--sev' as string]: SEV_COLOR[m.severity] } : undefined}>
          <div className="mtile-k">{m.label}</div>
          <div className={`mtile-v ${m.severity ? 'sev' : ''}`}>
            {typeof m.value === 'number' ? fmtNum(m.value) : m.value}
            {m.unit && <small>{m.unit}</small>}
          </div>
        </div>
      ))}
    </div>
  );
}

export function EntityRow({ entity: r, extra, onClick, title }: { entity: EntityRef; extra?: React.ReactNode; onClick?: () => void; title?: string }) {
  return (
    <div className="erow" onClick={onClick ?? (() => openEntity(r, { pivot: true }))} title={title ?? `Pivot to ${TYPE_LABEL[r.type] ?? r.type} ${r.id}`}>
      <EntityIcon type={r.type} size={14} color={TYPE_COLOR[r.type]} />
      <div className="erow-b">
        <div className="erow-t">{r.title || r.id}</div>
        {r.subtitle && <div className="erow-s">{r.subtitle}</div>}
      </div>
      {extra}
      <span className="erow-go">›</span>
    </div>
  );
}

/** Linked entities grouped by relationship — clicking pivots the dossier. */
export function LinksSection({ links, title = 'Linked entities' }: { links: EntityLink[]; title?: string }) {
  const groups = useMemo(() => {
    const m = new Map<string, EntityLink[]>();
    for (const l of links) {
      if (!m.has(l.rel)) m.set(l.rel, []);
      m.get(l.rel)!.push(l);
    }
    return [...m.entries()];
  }, [links]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  if (!links.length) return null;
  return (
    <>
      <div className="d-section">
        <span>{title}</span>
        <span className="grow" />
        <span className="mono dim">{links.length}</span>
      </div>
      {groups.map(([rel, list]) => {
        const exp = open[rel] ?? list.length <= 6;
        const shown = exp ? list.slice(0, 60) : list.slice(0, 4);
        return (
          <div key={rel} className="link-group">
            <div className="link-rel">
              <span className="rel-name">{humanizeKey(rel).toUpperCase()}</span>
              <span className="rel-line" />
              <span className="mono dim">{list.length}</span>
            </div>
            {shown.map((l, i) => (
              <EntityRow key={`${l.entity.type}:${l.entity.id}:${i}`} entity={l.entity} extra={l.distanceM != null ? <span className="erow-d mono">{fmtDistance(l.distanceM)}</span> : undefined} />
            ))}
            {list.length > shown.length && (
              <button className="more-btn" onClick={() => setOpen({ ...open, [rel]: true })}>
                + {list.length - shown.length} more
              </button>
            )}
          </div>
        );
      })}
    </>
  );
}

export function EventList({ events, title = 'Related events', limit = 30, now = Date.now() }: { events: IntelEvent[]; title?: string; limit?: number; now?: number }) {
  if (!events.length) return null;
  return (
    <>
      <div className="d-section">
        <span>{title}</span>
        <span className="grow" />
        <span className="mono dim">{events.length}</span>
      </div>
      <div className="ev-timeline">
        {events.slice(0, limit).map((e) => (
          <div key={e.id} className="evt" onClick={() => openEvent(e, { pivot: true })} title={e.detail ?? e.title}>
            <span className="evt-time mono">
              {fmtHM(e.time * 1000)}
              <small>{fmtAgo(e.time * 1000, now)}</small>
            </span>
            <span className="evt-dot" style={{ background: SEV_COLOR[e.severity] }} />
            <span className="evt-b">
              <span className="evt-t">
                <EntityIcon type={CATEGORY_ICON[e.category] ?? 'event'} size={11} /> {e.title}
              </span>
              <span className="evt-s">
                {e.severity} · {e.category} · {e.source}
              </span>
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

export function SectionRows({ sections }: { sections?: { title: string; rows: { label: string; value: string | number }[] }[] }) {
  if (!sections?.length) return null;
  return (
    <>
      {sections.map((s, i) => (
        <div key={i}>
          <div className="d-section">
            <span>{s.title}</span>
          </div>
          <table className="props">
            <tbody>
              {s.rows.map((r, j) => (
                <tr key={j}>
                  <td className="k">{r.label}</td>
                  <td className={`v ${typeof r.value === 'number' ? 'num' : ''}`}>{typeof r.value === 'number' ? fmtNum(r.value) : String(r.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </>
  );
}
