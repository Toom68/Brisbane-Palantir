import { useEffect, useRef, useState } from 'react';
import { EntityIcon } from '../components/EntityIcon.tsx';
import { useNow } from '../components/useNow.ts';
import { entityKey, hasCoords, TYPE_COLOR, TYPE_LABEL } from '../lib/entity.ts';
import { useStore } from '../lib/store.ts';
import { fmtAgo, fmtDateTime } from '../lib/time.ts';
import { mapCtl } from '../map/controller.ts';
import { bboxOf } from '../map/geo.ts';
import { setView } from '../state/app.ts';
import {
  addNote,
  cases,
  createCase,
  deleteCase,
  exportCase,
  importCases,
  removeFromCase,
  removeNote,
  renameCase,
  setActiveCase,
  setEntityNote,
  type Case,
} from '../state/cases.ts';
import { openEntity } from '../state/nav.ts';
import { pushToast } from '../state/toasts.ts';
import { openOmnibox } from '../state/ui.ts';
import { TypeBadge } from '../dossier/parts.tsx';

export default function CasesApp() {
  const list = useStore(cases, (s) => s.cases);
  const activeId = useStore(cases, (s) => s.activeId);
  const c = list.find((x) => x.id === activeId) ?? null;
  const fileRef = useRef<HTMLInputElement>(null);
  const now = useNow(30_000);
  const onImport = async (f: File | undefined) => {
    if (!f) return;
    try {
      const n = importCases(await f.text());
      pushToast({ title: `Imported ${n} investigation${n > 1 ? 's' : ''}`, severity: 'low' }, 3000);
    } catch (e) {
      pushToast({ title: 'Import failed', sub: e instanceof Error ? e.message : String(e), severity: 'high' }, 5000);
    }
  };
  return (
    <div className="app-full cases">
      <aside className="cases-list">
        <div className="section-title">
          <span className="grow">Investigations</span>
          <span className="mono">{list.length}</span>
        </div>
        <div className="btn-row" style={{ padding: '0 12px 10px' }}>
          <button className="btn on" onClick={() => createCase()}>
            + New
          </button>
          <button className="btn" onClick={() => fileRef.current?.click()}>
            Import JSON
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              onImport(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        {list.map((x) => (
          <div key={x.id} className={`case-li ${x.id === activeId ? 'on' : ''}`} onClick={() => setActiveCase(x.id)}>
            <div className="case-n">{x.name}</div>
            <div className="case-m mono">
              {x.entities.length} ENT · {x.notes.length} NOTES · {fmtAgo(x.updated, now)}
            </div>
          </div>
        ))}
        {!list.length && <div className="empty">No investigations yet. Create one, or add entities from any dossier with “+ Case”.</div>}
      </aside>
      <section className="case-main">
        {c ? <CaseDetail key={c.id} c={c} now={now} /> : <div className="empty" style={{ paddingTop: 80 }}>Select or create an investigation.</div>}
      </section>
    </div>
  );
}

function CaseDetail({ c, now }: { c: Case; now: number }) {
  const [name, setName] = useState(c.name);
  const [note, setNote] = useState('');
  useEffect(() => setName(c.name), [c.name]);
  const located = c.entities.filter((e) => hasCoords(e.ref));
  const showOnMap = () => {
    cases.set({ showOnMap: true });
    setView('map');
    const pts = located.map((e) => [e.ref.lon!, e.ref.lat!]);
    if (pts.length) {
      const b = bboxOf({ type: 'MultiPoint', coordinates: pts });
      if (b) setTimeout(() => mapCtl.map.fitBounds(b, { padding: 120, maxZoom: 15, duration: 900 }), 50);
    }
  };
  const save = () => {
    if (!note.trim()) return;
    addNote(c.id, note.trim());
    setNote('');
  };
  const byType = new Map<string, number>();
  for (const e of c.entities) byType.set(e.ref.type, (byType.get(e.ref.type) ?? 0) + 1);
  return (
    <>
      <div className="case-head">
        <div className="grow">
          <div className="insp-kicker">
            INVESTIGATION · <span className="mono">{c.id}</span>
          </div>
          <input
            className="case-title"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== c.name && renameCase(c.id, name.trim())}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
          <div className="dim">
            Opened {fmtDateTime(c.created)} · updated {fmtAgo(c.updated, now)} · {c.entities.length} entities · {c.graph.edges.length} links
          </div>
        </div>
        <div className="btn-row">
          <button className="btn on" onClick={() => setView('graph')}>
            Link analysis ›
          </button>
          <button className="btn" onClick={showOnMap} disabled={!located.length}>
            Show on map
          </button>
          <button className="btn" onClick={() => openOmnibox()}>
            + Add entity
          </button>
          <button className="btn" onClick={() => exportCase(c.id)}>
            Export JSON
          </button>
          <button className="btn" onClick={() => confirm(`Delete “${c.name}”?`) && deleteCase(c.id)}>
            Delete
          </button>
        </div>
      </div>
      <div className="case-cols">
        <div className="case-ents">
          <div className="section-title">
            <span className="grow">Entities</span>
            {[...byType.entries()].map(([t, n]) => (
              <span key={t} className="type-count" style={{ color: TYPE_COLOR[t as keyof typeof TYPE_COLOR] }}>
                <EntityIcon type={t} size={11} /> {n}
              </span>
            ))}
          </div>
          {!c.entities.length && <div className="empty">No entities yet. Open any dossier (map click, search, events) and press “+ Case”.</div>}
          <table className="grid case-table">
            <tbody>
              {c.entities.map((e) => {
                const key = entityKey(e.ref);
                return (
                  <tr key={key}>
                    <td style={{ width: 30 }}>
                      <EntityIcon type={e.ref.type} size={14} color={TYPE_COLOR[e.ref.type]} />
                    </td>
                    <td className="ce-t" onClick={() => openEntity(e.ref)} title="Open dossier">
                      <div>{e.ref.title}</div>
                      <div className="dim mono" style={{ fontSize: 10 }}>
                        {e.ref.type}:{e.ref.id}
                      </div>
                    </td>
                    <td style={{ width: 100 }}>
                      <TypeBadge type={e.ref.type} />
                    </td>
                    <td style={{ width: 210 }}>
                      <input
                        className="note-in"
                        placeholder="Annotation…"
                        defaultValue={e.note ?? ''}
                        onBlur={(ev) => ev.target.value !== (e.note ?? '') && setEntityNote(c.id, key, ev.target.value)}
                      />
                    </td>
                    <td className="mono dim" style={{ width: 80 }}>
                      {fmtAgo(e.added, now)}
                    </td>
                    <td style={{ width: 40 }}>
                      <button className="icon-btn" title="Remove from case" onClick={() => removeFromCase(c.id, key)}>
                        ×
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="case-notes">
          <div className="section-title">
            <span className="grow">Analyst notes</span>
            <span className="mono">{c.notes.length}</span>
          </div>
          <div style={{ padding: '0 12px 10px' }}>
            <textarea
              className="note-area"
              placeholder="Record an observation, hypothesis or tasking…  (Ctrl+Enter to save)"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
              }}
            />
            <button className="btn" disabled={!note.trim()} onClick={save}>
              Add note
            </button>
          </div>
          {c.notes.map((n) => (
            <div key={n.id} className="note">
              <div className="note-h mono">
                {fmtDateTime(n.time)} · ANALYST-01
                <button className="icon-btn" onClick={() => removeNote(c.id, n.id)} title="Delete note">
                  ×
                </button>
              </div>
              <div className="note-t">{n.text}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="case-foot dim">
        Types in case: {[...byType.keys()].map((t) => TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t).join(', ') || '—'}
      </div>
    </>
  );
}
