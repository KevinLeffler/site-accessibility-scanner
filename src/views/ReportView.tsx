import { useEffect, useMemo, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Category, Report, Severity } from '../shared/types';
import { CATEGORY_INFO, SEVERITY_INFO, standardText } from '../shared/types';
import { byLevel, groupProblems, LEVEL_RANK, noPagesReason, targetLevel, overallScore, scoreCategories, siteName, type Problem } from '../shared/report';
import { toCsv, toMarkdown } from '../shared/markdown';
import { deleteReport, loadReport, reportFileText } from '../scan/store';
import { ChangeSincePrevious, LinksTable, PagesTable, previousScan, ProblemRow } from './ReportParts';
import { useScan } from '../scan/controller';
import { CAT_COLOR, CAT_ICON, fmtDate, go, Icon, saveFile, scoreColor, scoreWords, SEV_COLOR } from '../ui/common';
import { FixDialog } from './FixDialog';
import { ReportPrint } from './ReportPrint';
import { DISCLAIMER } from '../shared/disclaimer';
import { onSiteWords, withoutSiteWords } from '../scan/sitewords';

type Tab = 'problems' | 'review' | 'pages' | 'links';

export function fileBase(report: Report) {
  return 'site-scan-' + siteName(report).replace(/[^a-z0-9.-]+/gi, '-').replace(/^-|-$/g, '') + '-' + report.createdAt.slice(0, 10);
}

export function ReportView({ id }: { id: string }) {
  return (
    <div className="page">
      <ReportLoader id={id} />
    </div>
  );
}

function ReportLoader({ id }: { id: string }) {
  const [report, setReport] = useState<Report | null | undefined>(undefined);
  useEffect(() => {
    setReport(undefined);
    loadReport(id).then(setReport);
  }, [id]);
  if (report === undefined)
    return (
      <div className="empty" role="status">
        <div className="bar indeterminate" style={{ maxWidth: 320, margin: '0 auto 14px' }}><i /></div>
        <p>Opening the report...</p>
      </div>
    );
  if (!report)
    return (
      <div className="empty">
        <div className="big" aria-hidden="true">?</div>
        <h1>Report not found</h1>
        <p>It may have been deleted.</p>
        <a className="btn" href="#/reports">See saved reports</a>
      </div>
    );
  return <SiteWordsFilter report={report} />;
}

/** Re-draws the report when the site's spelling list changes, without those words. */
function SiteWordsFilter({ report }: { report: Report }) {
  const [v, setV] = useState(0);
  useEffect(() => onSiteWords(() => setV((n) => n + 1)), []);
  const shown = useMemo(() => withoutSiteWords(report), [report, v]);
  return <ReportBody report={shown} />;
}

function ReportBody({ report }: { report: Report }) {
  const problems = useMemo(() => groupProblems(report), [report]);
  const scores = useMemo(() => scoreCategories(report, problems), [report, problems]);
  const overall = overallScore(scores);
  const [tab, setTab] = useState<Tab>('problems');
  const [cat, setCat] = useState<Category | null>(null);
  const [sev, setSev] = useState<Severity | null>(null);
  const [legalOnly, setLegalOnly] = useState(false);
  const [pageFilter, setPageFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [fixOpen, setFixOpen] = useState(false);
  // The paper version is built only while printing (Download > Print, or Ctrl+P).
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const on = () => flushSync(() => setPrinting(true));
    const off = () => setPrinting(false);
    window.addEventListener('beforeprint', on);
    window.addEventListener('afterprint', off);
    return () => { window.removeEventListener('beforeprint', on); window.removeEventListener('afterprint', off); };
  }, []);

  const fixes = problems.filter((p) => p.kind === 'violation');
  const reviews = problems.filter((p) => p.kind === 'review');
  const count = (s: Severity) => fixes.filter((p) => p.severity === s).reduce((n, p) => n + p.elements.length, 0);
  const legal = fixes.filter((p) => p.wcagLevel === 'A' || p.wcagLevel === 'AA');
  const okPages = report.pages.filter((p) => !p.error);
  const brokenLinks = Object.entries(report.linkStatus ?? {}).filter(([, s]) => s.status >= 400 || s.status === 0);
  const [prev, setPrev] = useState<string | null>(null);
  const scan = useScan();
  useEffect(() => {
    previousScan(report).then(setPrev);
  }, [report]);

  const filter = (list: Problem[]) =>
    list.filter(
      (p) =>
        (!cat || p.category === cat) &&
        (!sev || p.severity === sev) &&
        (!legalOnly || p.wcagLevel === 'A' || p.wcagLevel === 'AA') &&
        (!pageFilter || p.pages.some((x) => x.url === pageFilter)) &&
        (!query || (p.title + ' ' + p.rule + ' ' + p.standards.join(' ')).toLowerCase().includes(query.toLowerCase())),
    );

  const shown = filter(tab === 'review' ? reviews : fixes);

  // Nothing was checked: say so. A score here would read as "the site is fine".
  if (!okPages.length)
    return (
      <>
        <div className="report-head">
          <div className="grow">
            <p className="faint" style={{ margin: 0, fontSize: '0.85rem' }}>Website scan | {fmtDate(report.createdAt)}</p>
            <h1>{siteName(report)}</h1>
            <p className="muted" style={{ margin: 0 }}>0 pages scanned</p>
          </div>
          <div className="row">
            {report.source.mode === 'url' && (
              <button className="btn btn-primary btn-big" type="button" onClick={() => scan.startCheck(report.source.target)} disabled={scan.running}><Icon name="refresh" /> Scan again</button>
            )}
          </div>
        </div>
        <div className="callout no-pages" role="alert" style={{ borderLeftColor: 'var(--critical)' }}>
          <p><b>No pages could be checked, so there is no score.</b></p>
          <p>{noPagesReason(report)}</p>
          <p className="muted">Address: {report.source.target}. Check the address opens in your browser, then scan again. This is not a clean result: nothing on the site was looked at.</p>
          {report.notes?.map((n, i) => <p key={i} className="muted">{n}</p>)}
        </div>
      </>
    );

  return (
    <>
      <div className="report-head">
        <div className="grow">
          <p className="faint" style={{ margin: 0, fontSize: '0.85rem' }}>
            {report.source.mode === 'files' ? 'Uploaded site files' : report.source.mode === 'paste' ? 'Pasted HTML' : report.source.mode === 'bookmarklet' ? 'Bookmark button' : report.source.mode === 'cli' ? 'Command-line scan' : 'Website scan'} | {fmtDate(report.createdAt)}
          </p>
          <h1>{siteName(report)}</h1>
          <p className="muted" style={{ margin: 0 }}>
            {okPages.length} page{okPages.length === 1 ? '' : 's'} scanned{report.pages.length > okPages.length ? `, ${report.pages.length - okPages.length} could not load` : ''} | {standardText(report.settings)}
          </p>
        </div>
        <div className="row">
          <button className="btn btn-primary btn-big" type="button" onClick={() => setFixOpen(true)}><Icon name="sparkle" /> Fix with AI</button>
          <DownloadMenu report={report} />
          {report.source.mode === 'url' && (
            <button className="btn" type="button" onClick={() => scan.startCheck(report.source.target)} disabled={scan.running}><Icon name="refresh" /> Scan again</button>
          )}
        </div>
      </div>

      <section className="summary" aria-label="Summary">
        <div className="panel score-card">
          <ScoreRing score={overall} />
          <b style={{ marginTop: 10, color: scoreColor(overall) }}>{scoreWords(overall)}</b>
          <span className="faint" style={{ fontSize: '0.8rem' }}>Overall score out of 100</span>
        </div>
        <div className="panel">
          <div className="kpis">
            <div className="kpi"><div className="n" style={{ color: 'var(--critical)' }}>{count('critical')}</div><div className="l">Critical</div></div>
            <div className="kpi"><div className="n" style={{ color: 'var(--serious)' }}>{count('serious')}</div><div className="l">High priority</div></div>
            <div className="kpi"><div className="n" style={{ color: '#ffb4c0' }}>{legal.length}</div><div className="l">WCAG A/AA failure types (legal risk)</div></div>
            <div className="kpi"><div className="n" style={{ color: 'var(--review)' }}>{reviews.length}</div><div className="l">Need manual review</div></div>
          </div>
          <div className="cat-cards" role="group" aria-label="Filter by area">
            {scores.map((s) => {
              const total = s.counts.critical + s.counts.serious + s.counts.moderate + s.counts.minor;
              return (
                <button
                  key={s.category}
                  type="button"
                  className={'cat-card' + (s.enabled ? '' : ' off')}
                  aria-pressed={cat === s.category}
                  onClick={() => { setCat(cat === s.category ? null : s.category); setTab('problems'); }}
                  disabled={!s.enabled}
                  title={s.enabled ? `Show only ${s.label}` : 'Not checked in this scan'}
                >
                  <div className="top">
                    <span className="cat-icon" style={{ background: CAT_COLOR[s.category] + '22', color: CAT_COLOR[s.category] }}><Icon name={CAT_ICON[s.category]} size={15} /></span>
                    {s.label}
                    <span className={'grade grade-' + (s.enabled ? s.grade : 'A')} aria-label={`Grade ${s.grade}`}>{s.enabled ? s.grade : '-'}</span>
                  </div>
                  <div className="minibar" aria-hidden="true">
                    {(['critical', 'serious', 'moderate', 'minor'] as Severity[]).map((k) => (
                      <i key={k} style={{ width: total ? (s.counts[k] / total) * 100 + '%' : 0, background: SEV_COLOR[k] }} />
                    ))}
                  </div>
                  <div className="sub">{s.enabled ? (s.problems ? `${s.problems} problem type${s.problems === 1 ? '' : 's'}, score ${s.score}` : 'No problems found') : 'Not checked'}</div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {printing && <ReportPrint report={report} problems={problems} scores={scores} overall={overall} />}
      {prev && <ChangeSincePrevious report={report} problems={fixes} prevId={prev} />}

      {(report.notes?.length ?? 0) > 0 && (
        <div className="callout" style={{ marginBottom: 18 }}>
          {report.notes!.map((n, i) => <p key={i}>{n}</p>)}
        </div>
      )}

      <div className="tabs" role="tablist" aria-label="Report sections">
        {([
          ['problems', 'Problems to fix', fixes.length],
          ['review', 'Needs manual review', reviews.length],
          ['pages', 'Pages', report.pages.length],
          ['links', 'Broken links', brokenLinks.length],
        ] as [Tab, string, number][]).map(([t, label, n]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className="tab" onClick={() => setTab(t)}>
            {label} <span className="count">{n}</span>
          </button>
        ))}
      </div>

      {(tab === 'problems' || tab === 'review') && (
        <>
          <div className="filters" role="group" aria-label="Filters">
            {(['critical', 'serious', 'moderate', 'minor'] as Severity[]).map((s) => (
              <button key={s} type="button" className="chip" aria-pressed={sev === s} onClick={() => setSev(sev === s ? null : s)}>
                <span style={{ width: 8, height: 8, borderRadius: 9, background: SEV_COLOR[s], display: 'inline-block' }} aria-hidden="true" /> {SEVERITY_INFO[s].label}
              </button>
            ))}
            <button type="button" className="chip" aria-pressed={legalOnly} onClick={() => setLegalOnly(!legalOnly)}>WCAG A/AA only</button>
            {cat && <button type="button" className="chip" aria-pressed="true" onClick={() => setCat(null)}>{CATEGORY_INFO[cat].label} <Icon name="x" size={14} /></button>}
            {pageFilter && <button type="button" className="chip" aria-pressed="true" onClick={() => setPageFilter(null)} title={pageFilter}>One page <Icon name="x" size={14} /></button>}
            <span className="grow" />
            <label htmlFor="q" className="sr-only">Search problems</label>
            <input id="q" type="search" placeholder="Search problems" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          {shown.length === 0 ? (
            <div className="empty">
              <div className="big" aria-hidden="true"><Icon name="check" size={40} /></div>
              <p>{(tab === 'review' ? reviews : fixes).length ? 'Nothing matches these filters.' : tab === 'review' ? 'Nothing needs manual review.' : 'No problems found in the areas checked.'}</p>
            </div>
          ) : (
            byLevel(shown).map((g) => (
              <section key={g.id} className="level-group" aria-labelledby={'lvl-' + g.id}>
                <div className="level-head">
                  <h2 id={'lvl-' + g.id}>{g.title} <span className="count">{g.items.length}</span></h2>
                  {(g.id === 'A' || g.id === 'AA' || g.id === 'AAA') && LEVEL_RANK[g.id] <= LEVEL_RANK[targetLevel(report.settings)] && <span className="level-target">Your target</span>}
                  <span className="faint level-blurb">{g.blurb}</span>
                </div>
                <div className="problems">
                  {g.items.map((p) => <ProblemRow key={p.key} p={p} report={report} />)}
                </div>
              </section>
            ))
          )}
        </>
      )}

      {tab === 'pages' && <PagesTable report={report} onPick={(u) => { setPageFilter(u); setTab('problems'); }} />}
      {tab === 'links' && <LinksTable report={report} broken={brokenLinks} />}

      <div className="row" style={{ marginTop: 30 }}>
        <span className="grow" />
        <button className="btn btn-ghost btn-danger btn-sm" type="button" onClick={() => { if (confirm('Delete this report?')) { void deleteReport(report.id).then(() => go('reports')); } }}>
          <Icon name="trash" /> Delete report
        </button>
      </div>

      <p className="disclaimer"><b>No guarantee.</b> {DISCLAIMER}</p>

      {fixOpen && <FixDialog report={report} onClose={() => setFixOpen(false)} />}
    </>
  );
}

function ScoreRing({ score }: { score: number }) {
  const r = 64;
  const c = 2 * Math.PI * r;
  return (
    <div className="ring" role="img" aria-label={`Score ${score} out of 100`}>
      <svg width="150" height="150" viewBox="0 0 150 150" aria-hidden="true">
        <circle cx="75" cy="75" r={r} fill="none" stroke="var(--panel-2)" strokeWidth="12" />
        <circle cx="75" cy="75" r={r} fill="none" stroke={scoreColor(score)} strokeWidth="12" strokeLinecap="round" strokeDasharray={`${(score / 100) * c} ${c}`} />
      </svg>
      <div className="val" aria-hidden="true"><div>{score}<small>/ 100</small></div></div>
    </div>
  );
}

function DownloadMenu({ report }: { report: Report }) {
  const [open, setOpen] = useState(false);
  const base = fileBase(report);
  return (
    <div style={{ position: 'relative' }}>
      <button className="btn" type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}><Icon name="download" /> Download</button>
      {open && (
        <div className="panel" style={{ position: 'absolute', right: 0, top: '110%', zIndex: 10, padding: 8, minWidth: 250, display: 'grid', gap: 4, boxShadow: 'var(--shadow)' }} onMouseLeave={() => setOpen(false)}>
          <button className="btn btn-ghost" style={{ justifyContent: 'flex-start' }} type="button" onClick={() => { void saveFile('ACCESSIBILITY-FIXES.md', toMarkdown(report), 'text/markdown'); setOpen(false); }}>Fix plan for AI (.md)</button>
          <button className="btn btn-ghost" style={{ justifyContent: 'flex-start' }} type="button" onClick={() => { void saveFile(base + '.json', reportFileText(report), 'application/json'); setOpen(false); }}>Report file to send or keep (.json)</button>
          <button className="btn btn-ghost" style={{ justifyContent: 'flex-start' }} type="button" onClick={() => { void saveFile(base + '.csv', toCsv(report), 'text/csv'); setOpen(false); }}>Spreadsheet (.csv)</button>
          <button className="btn btn-ghost" style={{ justifyContent: 'flex-start' }} type="button" onClick={() => { setOpen(false); setTimeout(() => window.print(), 50); }}>PDF report (print or save)</button>
        </div>
      )}
    </div>
  );
}

