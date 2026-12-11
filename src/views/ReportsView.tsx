import { useEffect, useState } from 'react';
import { deleteReport, listReports, loadReport, reportFileText, type ReportSummary } from '../scan/store';
import { call, isDesktop } from '../desktop';
import { fmtDate, Icon, saveFile, scoreColor } from '../ui/common';
import { fileBase } from './ReportView';
import { OpenReport } from './HomeView';

function size(bytes?: number) {
  if (!bytes) return '';
  return bytes > 1_000_000 ? ` | ${(bytes / 1_000_000).toFixed(1)} MB` : ` | ${Math.max(1, Math.round(bytes / 1000))} KB`;
}

export function ReportsView() {
  const [list, setList] = useState<ReportSummary[] | null>(null);
  const [opening, setOpening] = useState(false);
  /** Saves the report as one file a person can send to someone else. */
  const sendFile = async (id: string) => {
    const r = await loadReport(id);
    if (r) await saveFile(fileBase(r) + '.json', reportFileText(r), 'application/json');
  };
  useEffect(() => {
    listReports().then((l) => setList([...l]));
  }, []);
  return (
    <section className="page">
      <div className="row" style={{ marginBottom: 18 }}>
        <div className="grow">
          <h1>Saved reports</h1>
          <p className="muted" style={{ margin: 0 }}>Every scan is saved here automatically. To send a report to someone, press Save file on its line and send them that file. They open it here, in their own copy of this app.</p>
        </div>
        <button type="button" className="btn" aria-expanded={opening} onClick={() => setOpening(!opening)}><Icon name="file" /> Open a report file</button>
        {isDesktop && <button type="button" className="btn" onClick={() => call('open_folder', { sub: 'reports' })}><Icon name="folderOpen" /> Show the folder</button>}
      </div>
      {opening && (
        <section className="panel" style={{ marginBottom: 18 }} aria-label="Open a report file">
          <OpenReport />
        </section>
      )}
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
                <button className="btn btn-sm" type="button" aria-label={`Save the report for ${r.site}, ${fmtDate(r.createdAt)}, as a file to send`} onClick={() => void sendFile(r.id)}><Icon name="download" /> Save file</button>
                <button className="btn btn-sm btn-ghost btn-danger" type="button" aria-label={`Delete report for ${r.site}, ${fmtDate(r.createdAt)}`} onClick={async () => { if (confirm('Delete this report?')) { await deleteReport(r.id); setList([...(await listReports())]); } }}>
                  <Icon name="trash" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
