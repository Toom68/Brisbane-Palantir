import { useEffect, useMemo, useRef, useState } from 'react';
import { ENTITY_PATHS, EntityIcon } from '../components/EntityIcon.tsx';
import { entityKey, TYPE_COLOR, TYPE_LABEL } from '../lib/entity.ts';
import { humanizeKey } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { setView } from '../state/app.ts';
import { cases, createCase, expandInGraph, linkExisting, removeGraphNode, setActiveCase, type Case } from '../state/cases.ts';
import { activeTarget, dossiers, fetchDossier } from '../state/dossier.ts';
import { openEntity } from '../state/nav.ts';
import { openOmnibox } from '../state/ui.ts';
import type { EntityRef } from '../types.ts';

interface SimNode {
  key: string;
  ref: EntityRef;
  primary: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  fixed: boolean;
}
interface SimEdge {
  a: SimNode;
  b: SimNode;
  rel: string;
}

// Positions survive app switches.
const positions = new Map<string, { x: number; y: number; fixed: boolean }>();
const pathCache = new Map<string, Path2D>();
const iconPath = (t: string) => {
  let p = pathCache.get(t);
  if (!p) {
    p = new Path2D(ENTITY_PATHS[t as keyof typeof ENTITY_PATHS] ?? ENTITY_PATHS.feature);
    pathCache.set(t, p);
  }
  return p;
};

export default function GraphApp() {
  const list = useStore(cases, (s) => s.cases);
  const activeId = useStore(cases, (s) => s.activeId);
  const c = list.find((x) => x.id === activeId) ?? null;
  if (!c)
    return (
      <div className="app-full graph">
        <div className="empty" style={{ paddingTop: 100 }}>
          <div>Link analysis works on an investigation.</div>
          <div className="btn-row" style={{ justifyContent: 'center', marginTop: 12 }}>
            <button className="btn on" onClick={() => createCase()}>
              + New investigation
            </button>
            <button className="btn" onClick={() => openOmnibox()}>
              Search entities
            </button>
          </div>
        </div>
      </div>
    );
  return <Graph c={c} cases={list} />;
}

function Graph({ c, cases: all }: { c: Case; cases: Case[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<SimNode | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const selKey = useStore(dossiers, () => {
    const t = activeTarget();
    return t?.kind === 'entity' ? entityKey(t.ref) : null;
  });

  // Build simulation graph from the case.
  const sim = useMemo(() => {
    const nodes = new Map<string, SimNode>();
    const add = (ref: EntityRef, primary: boolean) => {
      const key = entityKey(ref);
      if (nodes.has(key)) return;
      const p = positions.get(key);
      nodes.set(key, {
        key,
        ref,
        primary,
        x: p?.x ?? (Math.random() - 0.5) * 300,
        y: p?.y ?? (Math.random() - 0.5) * 300,
        vx: 0,
        vy: 0,
        fixed: p?.fixed ?? false,
      });
    };
    for (const e of c.entities) add(e.ref, true);
    for (const r of c.graph.extra) add(r, false);
    const edges: SimEdge[] = [];
    for (const e of c.graph.edges) {
      const a = nodes.get(e.a);
      const b = nodes.get(e.b);
      if (a && b && a !== b) edges.push({ a, b, rel: e.rel });
    }
    return { nodes: [...nodes.values()], edges, expanded: new Set(c.graph.expanded) };
  }, [c]);

  // Link primary entities to each other from their dossiers (once per case/entity set).
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const e of c.entities) {
        if (!alive) return;
        const d = await fetchDossier(e.ref);
        if (d && alive) linkExisting(c.id, e.ref, d.links);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id, c.entities.length]);

  const view = useRef({ x: 0, y: 0, k: 1 });
  const alpha = useRef(1);
  const simRef = useRef(sim);
  simRef.current = sim;
  const hoverRef = useRef<SimNode | null>(null);
  hoverRef.current = hover;
  const selRef = useRef<string | null>(null);
  selRef.current = selKey;
  const filterRef = useRef('');
  filterRef.current = filter.toLowerCase();

  useEffect(() => {
    alpha.current = Math.max(alpha.current, 0.6);
  }, [sim]);

  // render + physics loop
  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext('2d')!;
    let raf = 0;
    let w = 0;
    let h = 0;
    const resize = () => {
      if (!wrapRef.current) return;
      const r = wrapRef.current.getBoundingClientRect();
      w = r.width;
      h = r.height;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrapRef.current!);
    resize();

    const step = () => {
      const { nodes, edges } = simRef.current;
      const a = alpha.current;
      if (a < 0.005) return;
      // repulsion
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        for (let j = i + 1; j < nodes.length; j++) {
          const m = nodes[j];
          let dx = n.x - m.x;
          let dy = n.y - m.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) {
            dx = Math.random() - 0.5;
            dy = Math.random() - 0.5;
            d2 = 1;
          }
          if (d2 > 250_000) continue;
          const f = (4200 / d2) * a;
          const d = Math.sqrt(d2);
          n.vx += (dx / d) * f;
          n.vy += (dy / d) * f;
          m.vx -= (dx / d) * f;
          m.vy -= (dy / d) * f;
        }
      }
      // springs
      for (const e of edges) {
        const dx = e.b.x - e.a.x;
        const dy = e.b.y - e.a.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const target = e.a.primary && e.b.primary ? 160 : 125;
        const f = (d - target) * 0.035 * a;
        e.a.vx += (dx / d) * f;
        e.a.vy += (dy / d) * f;
        e.b.vx -= (dx / d) * f;
        e.b.vy -= (dy / d) * f;
      }
      for (const n of nodes) {
        n.vx -= n.x * 0.004 * a;
        n.vy -= n.y * 0.004 * a;
        if (n.fixed) {
          n.vx = n.vy = 0;
          continue;
        }
        n.vx *= 0.82;
        n.vy *= 0.82;
        n.x += Math.max(-30, Math.min(30, n.vx));
        n.y += Math.max(-30, Math.min(30, n.vy));
      }
      alpha.current = a * 0.985;
    };

    const draw = () => {
      const { nodes, edges, expanded } = simRef.current;
      const v = view.current;
      ctx.clearRect(0, 0, w, h);
      // background grid
      ctx.save();
      ctx.strokeStyle = 'rgba(61,139,253,0.05)';
      ctx.lineWidth = 1;
      const gs = 40 * v.k;
      const ox = (w / 2 + v.x) % gs;
      const oy = (h / 2 + v.y) % gs;
      ctx.beginPath();
      for (let x = ox; x < w; x += gs) ctx.moveTo(x, 0), ctx.lineTo(x, h);
      for (let y = oy; y < h; y += gs) ctx.moveTo(0, y), ctx.lineTo(w, y);
      ctx.stroke();
      ctx.restore();

      ctx.save();
      ctx.translate(w / 2 + v.x, h / 2 + v.y);
      ctx.scale(v.k, v.k);
      const hv = hoverRef.current;
      const sel = selRef.current;
      const q = filterRef.current;
      const dim = (n: SimNode) => !!q && !`${n.ref.title} ${n.ref.type} ${n.ref.id}`.toLowerCase().includes(q);
      // edges
      for (const e of edges) {
        const hot = hv && (e.a === hv || e.b === hv);
        ctx.strokeStyle = hot ? 'rgba(96,165,250,0.9)' : 'rgba(120,140,165,0.28)';
        ctx.lineWidth = (hot ? 1.6 : 1) / v.k;
        ctx.beginPath();
        ctx.moveTo(e.a.x, e.a.y);
        ctx.lineTo(e.b.x, e.b.y);
        ctx.stroke();
        if (hot || v.k > 1.9) {
          ctx.fillStyle = hot ? '#93c5fd' : 'rgba(139,152,168,0.8)';
          ctx.font = `${10 / v.k}px ui-monospace, Menlo, monospace`;
          ctx.textAlign = 'center';
          ctx.fillText(humanizeKey(e.rel).toUpperCase(), (e.a.x + e.b.x) / 2, (e.a.y + e.b.y) / 2 - 3 / v.k);
        }
      }
      // nodes
      for (const n of nodes) {
        const r = n.primary ? 17 : 12;
        const col = TYPE_COLOR[n.ref.type] ?? '#94a3b8';
        ctx.globalAlpha = dim(n) ? 0.18 : 1;
        if (n.key === sel) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#3d8bfd';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        ctx.fillStyle = n.primary ? '#111a25' : '#0d131b';
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = n.primary ? 2 : 1.2;
        ctx.stroke();
        if (expanded.has(n.key)) {
          ctx.beginPath();
          ctx.arc(n.x + r * 0.72, n.y - r * 0.72, 2.6, 0, Math.PI * 2);
          ctx.fillStyle = '#f59e0b';
          ctx.fill();
        }
        // icon
        ctx.save();
        const s = (r * 1.15) / 16;
        ctx.translate(n.x - 8 * s, n.y - 8 * s);
        ctx.scale(s, s);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.stroke(iconPath(n.ref.type));
        ctx.restore();
        // label
        if (v.k > 0.55 || n.primary || n === hv) {
          const t = n.ref.title.length > 26 && n !== hv ? n.ref.title.slice(0, 25) + '…' : n.ref.title;
          // constant on-screen label size regardless of zoom
          const fs = Math.max(8, Math.min(13, 11 * Math.sqrt(v.k))) / v.k;
          ctx.font = `${n.primary ? 600 : 400} ${fs}px Inter, system-ui, sans-serif`;
          ctx.textAlign = 'center';
          ctx.lineWidth = 3 / v.k;
          ctx.strokeStyle = 'rgba(7,10,14,0.9)';
          ctx.strokeText(t, n.x, n.y + r + fs * 1.25);
          ctx.fillStyle = n.primary ? '#e2e8f0' : '#94a3b8';
          ctx.fillText(t, n.x, n.y + r + fs * 1.25);
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    };

    const loop = () => {
      step();
      draw();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      for (const n of simRef.current.nodes) positions.set(n.key, { x: n.x, y: n.y, fixed: n.fixed });
    };
  }, []);

  // ---- interaction ----
  const toWorld = (cx: number, cy: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const v = view.current;
    return { x: (cx - r.left - r.width / 2 - v.x) / v.k, y: (cy - r.top - r.height / 2 - v.y) / v.k };
  };
  const pick = (cx: number, cy: number) => {
    const p = toWorld(cx, cy);
    let best: SimNode | null = null;
    let bd = Infinity;
    for (const n of simRef.current.nodes) {
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      const r = (n.primary ? 17 : 12) + 4;
      if (d < r && d < bd) (best = n), (bd = d);
    }
    return best;
  };
  const drag = useRef<{ node: SimNode | null; sx: number; sy: number; vx: number; vy: number; moved: boolean } | null>(null);

  const expand = async (n: SimNode) => {
    setBusy((b) => new Set(b).add(n.key));
    const d = await fetchDossier(n.ref);
    setBusy((b) => {
      const x = new Set(b);
      x.delete(n.key);
      return x;
    });
    if (d) {
      expandInGraph(c.id, n.ref, d.links);
      alpha.current = 1;
    }
  };

  const onDown = (e: React.MouseEvent) => {
    const n = pick(e.clientX, e.clientY);
    drag.current = { node: n, sx: e.clientX, sy: e.clientY, vx: view.current.x, vy: view.current.y, moved: false };
  };
  const onMove = (e: React.MouseEvent) => {
    const d = drag.current;
    if (d) {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) d.moved = true;
      if (d.node && d.moved) {
        const p = toWorld(e.clientX, e.clientY);
        d.node.x = p.x;
        d.node.y = p.y;
        d.node.fixed = true;
        alpha.current = Math.max(alpha.current, 0.3);
      } else if (!d.node) {
        view.current.x = d.vx + (e.clientX - d.sx);
        view.current.y = d.vy + (e.clientY - d.sy);
      }
      return;
    }
    const n = pick(e.clientX, e.clientY);
    if (n !== hoverRef.current) setHover(n);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved && d.node) openEntity(d.node.ref, { fly: true });
  };
  const onWheel = (e: React.WheelEvent) => {
    const v = view.current;
    const r = canvasRef.current!.getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2;
    const my = e.clientY - r.top - r.height / 2;
    const k2 = Math.min(4, Math.max(0.2, v.k * Math.exp(-e.deltaY * 0.0015)));
    v.x = mx - ((mx - v.x) * k2) / v.k;
    v.y = my - ((my - v.y) * k2) / v.k;
    v.k = k2;
  };
  const fit = () => {
    const ns = simRef.current.nodes;
    if (!ns.length) return;
    const r = wrapRef.current!.getBoundingClientRect();
    const xs = ns.map((n) => n.x);
    const ys = ns.map((n) => n.y);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.min(1.3, Math.max(0.2, Math.min((r.width - 120) / (x1 - x0 || 1), (r.height - 120) / (y1 - y0 || 1))));
    view.current = { k, x: (-(x0 + x1) / 2) * k, y: (-(y0 + y1) / 2) * k };
  };
  const expandAll = async () => {
    for (const n of simRef.current.nodes.filter((x) => x.primary && !sim.expanded.has(x.key))) await expand(n);
  };

  const typeCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const n of sim.nodes) m.set(n.ref.type, (m.get(n.ref.type) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [sim]);

  return (
    <div className="app-full graph">
      <div className="graph-bar">
        <select className="input" style={{ width: 240 }} value={c.id} onChange={(e) => setActiveCase(e.target.value)}>
          {all.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <span className="mono dim">
          {sim.nodes.length} NODES · {sim.edges.length} LINKS
        </span>
        <span className="grow" />
        <input className="input" style={{ width: 200 }} placeholder="Highlight nodes…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <button className="btn" onClick={expandAll} disabled={busy.size > 0}>
          Expand all case entities
        </button>
        <button className="btn" onClick={fit}>
          Fit
        </button>
        <button className="btn" onClick={() => (alpha.current = 1)}>
          Re-layout
        </button>
        <button className="btn" onClick={() => setView('cases')}>
          Case ›
        </button>
      </div>
      <div className="graph-wrap" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          onMouseDown={onDown}
          onMouseMove={onMove}
          onMouseUp={onUp}
          onMouseLeave={() => {
            drag.current = null;
            setHover(null);
          }}
          onDoubleClick={(e) => {
            const n = pick(e.clientX, e.clientY);
            if (n) expand(n);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            const n = pick(e.clientX, e.clientY);
            if (n && !n.primary) removeGraphNode(c.id, n.key);
            else if (n) {
              n.fixed = !n.fixed;
              alpha.current = 0.3;
            }
          }}
          onWheel={onWheel}
          style={{ cursor: hover ? 'pointer' : 'grab' }}
        />
        {!sim.nodes.length && (
          <div className="graph-empty">
            <div>This investigation has no entities yet.</div>
            <div className="dim">Open dossiers anywhere and press “Graph” or “+ Case”.</div>
            <button className="btn on" onClick={() => openOmnibox()} style={{ marginTop: 10 }}>
              Search entities
            </button>
          </div>
        )}
        {hover && (
          <div className="graph-tip">
            <div className="tt-title">
              <EntityIcon type={hover.ref.type} size={12} color={TYPE_COLOR[hover.ref.type]} /> {hover.ref.title}
            </div>
            <div className="tt-sub">
              {TYPE_LABEL[hover.ref.type] ?? hover.ref.type} · {hover.primary ? 'case entity' : 'linked'} {busy.has(hover.key) ? '· expanding…' : sim.expanded.has(hover.key) ? '· expanded' : '· double-click to expand'}
            </div>
          </div>
        )}
        <div className="graph-legend">
          {typeCounts.map(([t, n]) => (
            <span key={t} style={{ color: TYPE_COLOR[t as keyof typeof TYPE_COLOR] }}>
              <EntityIcon type={t} size={11} /> {TYPE_LABEL[t as keyof typeof TYPE_LABEL] ?? t} <b className="mono">{n}</b>
            </span>
          ))}
          <span className="dim">Click: dossier · Double-click: expand links · Drag: move/pin · Right-click: unpin / remove</span>
        </div>
        {busy.size > 0 && (
          <div className="graph-busy">
            <span className="spinner" /> Expanding {busy.size}…
          </div>
        )}
      </div>
    </div>
  );
}
