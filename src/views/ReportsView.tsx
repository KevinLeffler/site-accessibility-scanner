import { useEffect, useState } from 'react';
import { deleteReport, listReports, type ReportSummary } from '../scan/store';
import { call, isDesktop } from '../desktop';
import { fmtDate, Icon, scoreColor } from '../ui/common';
import { OpenReport } from './HomeView';

function size(bytes?: number) {
  if (!bytes) return '';
  return bytes > 1_000_000 ? ` | ${(bytes / 1_000_000).toFixed(1)} MB` : ` | ${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function ReportsView() {
  const [list, setList] = useState<ReportSummary[] | null>(null);
  useEffect(() => {
    listReports().then((l) => setList([...l]));
  }, []);
  return (
    <section className="page">
      <div className="row" style={{ marginBottom: 18 }}>
        <div className="grow">
          <h1>Saved reports</h1>
          <p className="muted" style={{ margin: 0 }}>Every scan is saved here automatically. Reports are small and open in seconds, even for thousands of pages.</p>
        </div>
        {isDesktop && <button type="button" className="btn" onClick={() => call('open_folder', { sub: 'reports' })}><Icon name="folderOpen" /> Show the folder</button>}
      </div>
      {list === null ? null : list.length === 0 ? (
        <div className="panel empty">
          <div className="big" aria-hidden="true"><Icon name="list" size={40} /></div>
          <p>No reports yet. Type your website address at the top and press Start check.</p>
        </div>
      ) : (
        <div className="report-list">
          {list.map((r) => (
            <div className="report-item" key={r.id}>
              <div className="sc" style={{ background: 'var(--bg-2)', color: scoreColor(r.score), border: '1px solid var(--line)' }} aria-label={r.score < 0 ? 'No page could be checked' : `Score ${r.score}`}>{r.score < 0 ? '!' : r.score}</div>
              <div style={{ minWidth: 0 }}>
                <a className="name" href={'#/report/' + r.id}>{r.site}</a>
                <div className="muted" style={{ fontSize: '0.86rem' }}>
                  {fmtDate(r.createdAt)} | {r.mode === 'files' ? 'site files' : r.mode === 'paste' ? 'pasted HTML' : 'website'} | {r.pages.toLocaleString()} page{r.pages === 1 ? '' : 's'} | {r.problems} problem type{r.problems === 1 ? '' : 's'}{size(r.sizeBytes)}
                </div>
              </div>
              <div className="row actions">
                <a className="btn btn-sm" href={'#/report/' + r.id}>Open</a>
                <button className="btn btn-sm btn-ghost btn-danger" type="button" aria-label={`Delete report for ${r.site}, ${fmtDate(r.createdAt)}`} onClick={async () => { if (confirm('Delete this report?')) { await deleteReport(r.id); setList([...(await listReports())]); } }}>
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <section className="panel" style={{ marginTop: 22 }} aria-label="Open a report file">
        <OpenReport />
      </section>
    </section>
  );
}
