import { memo } from 'react';
import { fmtNum, humanizeKey, isImageUrl, isUrl } from '../lib/format.ts';
import { fmtDateTime } from '../lib/time.ts';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

export const PropsTable = memo(function PropsTable({ props, hidden }: { props: Record<string, unknown>; hidden?: Set<string> }) {
  const entries = Object.entries(props).filter(([k]) => !hidden?.has(k) && !k.startsWith('__'));
  if (!entries.length) return <div className="empty">No attributes.</div>;
  // images first so they are visible
  entries.sort((a, b) => Number(isImageUrl(b[0], b[1])) - Number(isImageUrl(a[0], a[1])));
  return (
    <table className="props">
      <tbody>
        {entries.map(([k, v]) =>
          isImageUrl(k, v) ? (
            <tr key={k}>
              <td className="v" colSpan={2}>
                <div className="k-inline">{humanizeKey(k)}</div>
                <a href={String(v)} target="_blank" rel="noreferrer">
                  <img src={String(v)} alt={k} loading="lazy" referrerPolicy="no-referrer" />
                </a>
              </td>
            </tr>
          ) : (
          <tr key={k}>
            <td className="k" title={k}>
              {humanizeKey(k)}
            </td>
            <Value k={k} v={v} />
          </tr>
          ),
        )}
      </tbody>
    </table>
  );
});

function Value({ k, v }: { k: string; v: unknown }) {
  if (v == null || v === '') return <td className="v null">—</td>;
  if (typeof v === 'number') return <td className="v num">{Number.isInteger(v) && Math.abs(v) > 1e9 && /time|date|updated|stamp/i.test(k) ? fmtDateTime(v < 1e12 ? v * 1000 : v) : fmtNum(v)}</td>;
  if (typeof v === 'boolean') return <td className="v num">{v ? 'true' : 'false'}</td>;
  if (typeof v === 'object')
    return (
      <td className="v">
        <pre>{JSON.stringify(v, null, 1).slice(0, 2000)}</pre>
      </td>
    );
  let s = String(v);
  // maplibre serialises nested props to JSON strings
  if ((s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'))) {
    try {
      return (
        <td className="v">
          <pre>{JSON.stringify(JSON.parse(s), null, 1).slice(0, 2000)}</pre>
        </td>
      );
    } catch {
      /* not json */
    }
  }
  if (isImageUrl(k, s))
    return (
      <td className="v">
        <a href={s} target="_blank" rel="noreferrer">
          <img src={s} alt={k} loading="lazy" referrerPolicy="no-referrer" />
        </a>
      </td>
    );
  if (isUrl(s))
    return (
      <td className="v">
        <a href={s} target="_blank" rel="noreferrer">
          {s.replace(/^https?:\/\//, '').slice(0, 80)} ↗
        </a>
      </td>
    );
  if (ISO_DATE.test(s) && s.length > 10) {
    const t = Date.parse(s);
    if (!Number.isNaN(t)) s = `${fmtDateTime(t)}`;
  }
  if (/<[a-z][\s\S]*>/i.test(s)) s = s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return <td className="v">{s}</td>;
}
