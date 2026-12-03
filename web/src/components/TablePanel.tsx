import { useEffect, useMemo, useRef, useState } from 'react';
import type { FieldInfo } from '../../../shared/types.ts';
import { api } from '../api.ts';
import { csvEscape, downloadText, fmtNum, humanizeKey, isUrl } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { layerManager } from '../map/layerManager.ts';
import { app } from '../state/app.ts';
import { Icon } from './Icon.tsx';

const PAGE = 100;

export default function TablePanel() {
  const target = useStore(app, (s) => s.table);
  const entry = useStore(app, (s) => (s.table ? s.catalogById.get(s.table.layerId) : undefined));
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [fields, setFields] = useState<FieldInfo[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [height, setHeight] = useState(() => Math.round(window.innerHeight * 0.38));
  const scrollRef = useRef<HTMLDivElement>(null);

  // reset on target change
  useEffect(() => {
    setQ('');
    setDq('');
    setPage(0);
    setWidths({});
  }, [target?.layerId, target?.source]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDq(q);
      setPage(0);
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!target) return;
    const ctrl = new AbortController();
    setErr(null);
    if (target.source === 'features') {
      const fc = layerManager.getData(target.layerId);
      const all = (fc?.features ?? []).map((f) => (f.properties ?? {}) as Record<string, unknown>);
      const ql = dq.trim().toLowerCase();
      const filtered = ql ? all.filter((r) => Object.values(r).some((v) => v != null && String(v).toLowerCase().includes(ql))) : all;
      setTotal(filtered.length);
      setRows(filtered.slice(page * PAGE, page * PAGE + PAGE));
      setFields(entry?.fields?.length ? entry.fields : deriveFields(all));
      setLoading(false);
      if (!fc) setErr('Layer data not loaded yet — enable the layer first.');
      return;
    }
    const url = entry?.recordsUrl;
    if (!url) {
      setErr('This layer has no tabular endpoint.');
      setRows([]);
      setTotal(0);
      return;
    }
    setLoading(true);
    api
      .records(url, { limit: PAGE, offset: page * PAGE, q: dq.trim() || undefined }, ctrl.signal)
      .then((r) => {
        const rr = Array.isArray(r.rows) ? r.rows : [];
        setRows(rr);
        setTotal(typeof r.total === 'number' ? r.total : rr.length);
        setFields(r.fields?.length ? r.fields : entry?.fields?.length ? entry.fields : deriveFields(rr));
        setLoading(false);
      })
      .catch((e) => {
        if (ctrl.signal.aborted) return;
        setErr(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [target, entry, page, dq]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [page, dq]);

  const cols = useMemo(() => fields.map((f) => f.name), [fields]);
  // Initial column widths from header + sampled content length (user resizes override).
  const autoW = useMemo(() => {
    const w: Record<string, number> = {};
    for (const f of fields) {
      const head = (f.label || humanizeKey(f.name)).length;
      let len = 0;
      const sample = rows.slice(0, 40);
      for (const r of sample) {
        const v = r[f.name];
        len = Math.max(len, v == null ? 1 : typeof v === 'object' ? 30 : String(v).length);
      }
      w[f.name] = Math.round(Math.min(340, Math.max(70, Math.max(head * 7.2, len * 6.8) + 22)));
    }
    return w;
  }, [fields, rows.length > 0]);
  const colW = (c: string) => widths[c] ?? autoW[c] ?? defaultWidth(c);
  const numeric = useMemo(() => {
    const s = new Set<string>();
    for (const c of cols) {
      const sample = rows.slice(0, 20).map((r) => r[c]).filter((v) => v != null && v !== '');
      if (sample.length && sample.every((v) => typeof v === 'number')) s.add(c);
    }
    return s;
  }, [cols, rows]);

  if (!target) return null;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const title = entry?.title ?? target.layerId;

  const startResize = (col: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colW(col);
    const move = (ev: MouseEvent) => setWidths((w) => ({ ...w, [col]: Math.max(50, startW + ev.clientX - startX) }));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const startHeight = (e: React.MouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const move = (ev: MouseEvent) => setHeight(Math.min(window.innerHeight * 0.8, Math.max(160, startH - (ev.clientY - startY))));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };

  const csv = () => {
    const lines = [cols.map(csvEscape).join(',')];
    for (const r of rows) lines.push(cols.map((c) => csvEscape(r[c])).join(','));
    const name = target.layerId.replace(/[^a-z0-9_-]+/gi, '_');
    downloadText(`${name}_p${page + 1}.csv`, lines.join('\r\n'));
  };

  return (
    <section className="table-panel" style={{ height }}>
      <div className="table-resize" onMouseDown={startHeight} />
      <div className="table-toolbar">
        <Icon name="table" size={13} className="dim" />
        <span className="ttl" title={title}>
          {title}
        </span>
        <span className="kind">{target.source === 'features' ? 'loaded features' : 'records'}</span>
        {loading && <span className="spinner" />}
        <span className="grow" />
        <input className="input" placeholder="Search rows…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="pager">
          <button className="icon-btn" disabled={page === 0} onClick={() => setPage(0)} title="First">
            «
          </button>
          <button className="icon-btn" disabled={page === 0} onClick={() => setPage(page - 1)} title="Previous">
            <Icon name="chevL" size={11} />
          </button>
          <span>
            {total ? `${fmtNum(page * PAGE + 1)}–${fmtNum(Math.min(total, page * PAGE + rows.length))}` : '0'} of {fmtNum(total)}
          </span>
          <button className="icon-btn" disabled={page >= pages - 1} onClick={() => setPage(page + 1)} title="Next">
            <Icon name="chevR" size={11} />
          </button>
          <button className="icon-btn" disabled={page >= pages - 1} onClick={() => setPage(pages - 1)} title="Last">
            »
          </button>
        </div>
        <button className="btn" onClick={csv} disabled={!rows.length} title="Download current page as CSV">
          <Icon name="download" size={12} /> CSV
        </button>
        {entry?.sourceUrl && (
          <a className="btn" href={entry.sourceUrl} target="_blank" rel="noreferrer">
            <Icon name="ext" size={12} /> Source
          </a>
        )}
        <button className="icon-btn" onClick={() => app.set({ table: null })} title="Close table">
          <Icon name="close" size={12} />
        </button>
      </div>
      <div className="table-scroll" ref={scrollRef}>
        {err ? (
          <div className="empty">{err}</div>
        ) : !rows.length && !loading ? (
          <div className="empty">No rows{dq ? ` matching “${dq}”` : ''}.</div>
        ) : (
          <table className="grid" style={{ width: 48 + cols.reduce((n, c) => n + colW(c), 0) }}>
            <colgroup>
              <col style={{ width: 48 }} />
              {cols.map((c) => (
                <col key={c} style={{ width: colW(c) }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th>#</th>
                {fields.map((f) => (
                  <th key={f.name} title={`${f.name}${f.type ? ` (${f.type})` : ''}`} style={{ position: 'sticky' }}>
                    {f.label || humanizeKey(f.name)}
                    <span className="rz" onMouseDown={(e) => startResize(f.name, e)} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className="rn">{page * PAGE + i + 1}</td>
                  {cols.map((c) => (
                    <Cell key={c} v={r[c]} num={numeric.has(c)} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

function Cell({ v, num }: { v: unknown; num: boolean }) {
  if (v == null || v === '') return <td className="dim">—</td>;
  if (typeof v === 'object') {
    const s = JSON.stringify(v);
    return <td title={s}>{s}</td>;
  }
  const s = String(v);
  if (isUrl(s))
    return (
      <td title={s}>
        <a href={s} target="_blank" rel="noreferrer">
          {s.replace(/^https?:\/\//, '')}
        </a>
      </td>
    );
  return (
    <td className={num ? 'num' : undefined} title={s.length > 20 ? s : undefined}>
      {num && typeof v === 'number' ? fmtNum(v) : s}
    </td>
  );
}

function deriveFields(rows: Record<string, unknown>[]): FieldInfo[] {
  const seen = new Set<string>();
  for (const r of rows.slice(0, 300)) for (const k of Object.keys(r)) seen.add(k);
  return [...seen].map((name) => ({ name }));
}

function defaultWidth(col: string) {
  return Math.min(260, Math.max(90, col.length * 8 + 30));
}
