import { fmtCompact } from '../lib/format.ts';
import { useStore } from '../lib/store.ts';
import { app } from '../state/app.ts';

export function LayerStatusBadge({ id, compact }: { id: string; compact?: boolean }) {
  const st = useStore(app, (s) => s.status[id]);
  if (!st) return null;
  switch (st.state) {
    case 'loading':
      return (
        <span className="st ok" title="Loading">
          <span className="spinner" />
          {!compact && 'loading'}
        </span>
      );
    case 'error':
      return (
        <span className="st err" title={st.error}>
          ⚠ {compact ? 'error' : (st.error ?? 'error').slice(0, 40)}
        </span>
      );
    case 'zoom':
      return (
        <span className="st zoom" title={`Zoom in to level ${st.minZoom} to view`}>
          ⌕ zoom ≥ {st.minZoom}
        </span>
      );
    case 'ready':
      return (
        <span className={`st ${st.truncated ? 'trunc' : 'ok'}`} title={st.truncated ? 'Result truncated by server — zoom in for full detail' : `${st.count ?? 0} features`}>
          {st.count != null && fmtCompact(st.count)}
          {st.truncated && ' TRUNC'}
        </span>
      );
    default:
      return null;
  }
}
