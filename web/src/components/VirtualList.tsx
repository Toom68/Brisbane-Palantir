import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

interface Props<T> {
  items: T[];
  height: (item: T) => number;
  render: (item: T, index: number) => ReactNode;
  getKey: (item: T, index: number) => string;
  overscan?: number;
  className?: string;
  /** change to reset scroll to top */
  resetKey?: string;
}

/** Minimal windowed list with variable (but known) row heights. */
export function VirtualList<T>({ items, height, render, getKey, overscan = 300, className, resetKey }: Props<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [viewH, setViewH] = useState(600);

  const offsets = useMemo(() => {
    const o = new Float64Array(items.length + 1);
    for (let i = 0; i < items.length; i++) o[i + 1] = o[i] + height(items[i]);
    return o;
  }, [items, height]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    setScroll(0);
  }, [resetKey]);

  const total = offsets[items.length];
  const top = Math.max(0, scroll - overscan);
  const bottom = scroll + viewH + overscan;
  // binary search first visible
  let lo = 0,
    hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= top) lo = mid + 1;
    else hi = mid;
  }
  const rows: ReactNode[] = [];
  for (let i = lo; i < items.length && offsets[i] < bottom; i++) {
    rows.push(
      <div key={getKey(items[i], i)} className="vrow" style={{ top: offsets[i], height: offsets[i + 1] - offsets[i] }}>
        {render(items[i], i)}
      </div>,
    );
  }

  return (
    <div ref={ref} className={className} onScroll={(e) => setScroll((e.target as HTMLDivElement).scrollTop)}>
      <div style={{ height: total, position: 'relative' }}>{rows}</div>
    </div>
  );
}
