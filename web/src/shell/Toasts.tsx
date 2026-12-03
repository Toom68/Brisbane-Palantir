import { useStore } from '../lib/store.ts';
import { SEV_COLOR } from '../lib/entity.ts';
import { openEntity, openEvent } from '../state/nav.ts';
import { dismissToast, toasts } from '../state/toasts.ts';

export function Toasts() {
  const list = useStore(toasts, (s) => s.list);
  if (!list.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          className={`toast sev-${t.severity}`}
          style={{ ['--sev' as string]: SEV_COLOR[t.severity] }}
          onClick={() => {
            if (t.event) openEvent(t.event);
            else if (t.entity) openEntity(t.entity);
            dismissToast(t.id);
          }}
        >
          <div className="toast-sev">{t.severity.toUpperCase()}</div>
          <div className="toast-body">
            <div className="toast-title">{t.title}</div>
            {t.sub && <div className="toast-sub">{t.sub}</div>}
          </div>
          <button
            className="icon-btn"
            onClick={(e) => {
              e.stopPropagation();
              dismissToast(t.id);
            }}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
