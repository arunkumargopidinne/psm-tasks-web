// Round funnel: one horizontal bar per round, its length = students who appeared,
// split into cleared (blue) and rejected (gold). Rounds still running show a light
// "result awaited" segment. Values are printed beside every bar and a table view is
// one click away, so nothing depends on colour alone.
import { useState } from 'react';

const SERIES = [
  { key: 'cleared', label: 'Cleared', color: 'var(--series-1)' },
  { key: 'rejected', label: 'Rejected', color: 'var(--series-2)' },
  { key: 'pending', label: 'Result awaited', color: '#e4dfd4' },
];

const pct = (a, b) => (b ? Math.round((a / b) * 100) : null);

/** rows: [{ key, label, sub?, appeared, cleared, rejected, estimated?, decided? }] */
export function RoundFunnel({ rows, emptyText = 'No round numbers yet.' }) {
  const [view, setView] = useState('chart');
  const [tip, setTip] = useState(null);
  const data = rows.map((r) => {
    const appeared = r.appeared ?? null;
    const cleared = r.cleared ?? null;
    const decided = r.decided ?? r.rejected != null;
    const rejected = decided ? r.rejected ?? (appeared != null && cleared != null ? Math.max(appeared - cleared, 0) : null) : null;
    const pending = !decided && appeared != null ? Math.max(appeared - (cleared || 0), 0) : 0;
    return { ...r, appeared, cleared, rejected, pending, decided, total: appeared ?? cleared ?? 0 };
  });
  const max = Math.max(1, ...data.map((d) => d.total));
  const any = data.some((d) => d.total > 0);
  const shown = SERIES.filter((s) => s.key !== 'pending' || data.some((d) => d.pending > 0));

  const tipFor = (e, d) => setTip({ x: e.clientX, y: e.clientY, d });

  return (
    <div>
      <div className="row between wrap gap-s mb-s">
        <div className="legend" aria-hidden={view === 'table'}>
          {shown.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}
        </div>
        <div className="seg" role="tablist" aria-label="View">
          <button type="button" className={view === 'chart' ? 'on' : ''} onClick={() => setView('chart')}>Chart</button>
          <button type="button" className={view === 'table' ? 'on' : ''} onClick={() => setView('table')}>Table</button>
        </div>
      </div>

      {!any ? <div className="empty">{emptyText}</div> : view === 'table' ? (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Round</th><th className="num">Appeared</th><th className="num">Cleared</th><th className="num">Rejected</th><th className="num">Pass rate</th></tr></thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.key}>
                  <td><b>{d.label}</b>{d.sub && <div className="muted tiny">{d.sub}</div>}</td>
                  <td className="num">{d.appeared ?? '-'}{d.estimated && <span className="est"> est.</span>}</td>
                  <td className="num">{d.cleared ?? '-'}</td>
                  <td className="num">{d.decided ? d.rejected ?? '-' : <span className="muted">awaited</span>}</td>
                  <td className="num">{d.decided && pct(d.cleared, d.appeared) != null ? `${pct(d.cleared, d.appeared)}%` : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="funnel" role="img" aria-label={`Round-wise results: ${data.map((d) => `${d.label} ${d.cleared ?? 0} of ${d.appeared ?? '?'} cleared`).join('; ')}`}>
          {data.map((d) => {
            const segs = [['cleared', d.cleared || 0], ['rejected', d.rejected || 0], ['pending', d.pending || 0]].filter(([, v]) => v > 0);
            const rate = d.decided ? pct(d.cleared, d.appeared) : null;
            return (
              <div key={d.key} className="funnel-row" onMouseMove={(e) => tipFor(e, d)} onMouseLeave={() => setTip(null)}>
                <div className="funnel-label">
                  <b>{d.label}</b>
                  {d.sub && <span className="muted tiny">{d.sub}</span>}
                </div>
                <div className="funnel-track">
                  <div className="funnel-bar" style={{ width: `${(d.total / max) * 100}%` }}>
                    {segs.map(([k, v]) => (
                      <span key={k} style={{ flexGrow: v, background: SERIES.find((s) => s.key === k).color }} />
                    ))}
                  </div>
                  {d.total === 0 ? <span className="funnel-val muted">No numbers yet</span> : <span className="funnel-val">
                    {d.cleared ?? 0}<span className="muted"> / {d.appeared ?? '?'}</span>
                    {rate != null && <span className="muted"> · {rate}%</span>}
                    {!d.decided && <span className="muted"> · awaited</span>}
                  </span>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {data.some((d) => d.estimated) && <p className="muted tiny mt-s">est. = appeared not entered, taken from the previous round's cleared count.</p>}

      {tip && (
        <div className="chart-tip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 270), top: tip.y + 14 }}>
          <b>{tip.d.label}</b>{tip.d.sub ? ` · ${tip.d.sub}` : ''}<br />
          Appeared: {tip.d.appeared ?? '-'}{tip.d.estimated ? ' (est.)' : ''}<br />
          Cleared: {tip.d.cleared ?? '-'}<br />
          {tip.d.decided ? <>Rejected: {tip.d.rejected ?? '-'}{pct(tip.d.cleared, tip.d.appeared) != null && <> · pass rate {pct(tip.d.cleared, tip.d.appeared)}%</>}</> : 'Result awaited'}
        </div>
      )}
    </div>
  );
}

/** Simple single-series horizontal bars (e.g. sessions per ASE). One series, so no legend box. */
export function HBars({ rows, unit = '' }) {
  const [tip, setTip] = useState(null);
  const max = Math.max(1, ...rows.map((r) => r.value || 0));
  return (
    <div className="funnel">
      {rows.map((r) => (
        <div key={r.key} className="funnel-row" onMouseMove={(e) => setTip({ x: e.clientX, y: e.clientY, r })} onMouseLeave={() => setTip(null)}>
          <div className="funnel-label"><b>{r.label}</b>{r.sub && <span className="muted tiny">{r.sub}</span>}</div>
          <div className="funnel-track">
            <div className="funnel-bar" style={{ width: `${((r.value || 0) / max) * 100}%` }}>
              {r.value > 0 && <span style={{ flexGrow: 1, background: 'var(--series-1)' }} />}
            </div>
            <span className="funnel-val">{r.value || 0}{(r.unit || unit) && <span className="muted"> {r.unit || unit}</span>}</span>
          </div>
        </div>
      ))}
      {tip && (
        <div className="chart-tip" style={{ left: Math.min(tip.x + 14, window.innerWidth - 270), top: tip.y + 14 }}>
          <b>{tip.r.label}</b><br />{tip.r.tip || `${tip.r.value} ${unit}`}
        </div>
      )}
    </div>
  );
}
