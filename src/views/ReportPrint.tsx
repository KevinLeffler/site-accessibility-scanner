// The report as a document for paper and PDF ("Print or save as PDF").
// Not the app screen sent to a printer: its own layout, with no buttons or menus, every
// problem opened (why it matters, how to fix, where), and every part of the report in it.
// It is only built while printing, and only shown on paper (see print.css).
import { useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { Report, Severity } from '../shared/types';
import { CATEGORY_INFO, SEVERITY_INFO, standardText } from '../shared/types';
import { byLevel, siteName, type CategoryScore, type Problem } from '../shared/report';
import { DISCLAIMER_SHORT } from '../shared/disclaimer';
import { fmtDate, scoreWords } from '../ui/common';
import './print.css';

/** A long list is cut short on paper: the report file and the app hold all of it. */
const MAX_ELEMENTS = 3;
const MAX_LINKS = 150;
const MAX_PAGES = 250;
const SEV_RANK: Record<Severity, number> = { critical: 0, serious: 1, moderate: 2, minor: 3 };

const n = (x: number) => x.toLocaleString();
const plural = (x: number, one: string, many = one + 's') => `${n(x)} ${x === 1 ? one : many}`;

/** A page address without the site in front, as short as it can be read. */
function shortUrl(url: string, report: Report): string {
  try {
    const u = new URL(url);
    const home = new URL(report.source.target);
    return u.host === home.host ? u.pathname + u.search || '/' : u.host + u.pathname + u.search;
  } catch {
    return url;
  }
}

function wherePages(pages: string[], total: number, report: Report): string {
  if (total > 1 && pages.length >= total) return `all ${n(total)} pages`;
  const first = pages.slice(0, 2).map((u) => shortUrl(u, report)).join(', ');
  return pages.length > 2 ? `${first} and ${plural(pages.length - 2, 'more page')}` : first;
}

function tone(score: number): 'bad' | 'mid' | 'good' {
  return score < 65 ? 'bad' : score < 90 ? 'mid' : 'good';
}

function Card({ p, report, pagesTotal }: { p: Problem; report: Report; pagesTotal: number }) {
  const more = p.elements.length - MAX_ELEMENTS;
  return (
    <div className={'pd-card pd-' + (p.kind === 'review' ? 'review' : p.severity)}>
      <h3>{p.title}</h3>
      <div className="pd-meta">
        {p.kind === 'review' ? 'For a person to check' : SEVERITY_INFO[p.severity].label} | {CATEGORY_INFO[p.category].label}
        {p.standards.length > 0 && ` | ${p.standards.slice(0, 3).join(', ')}`} | {plural(p.elements.length, 'element')} on {plural(p.pages.length, 'page')}
        {p.commonlyCited && ' | Often named in ADA letters'}
      </div>
      <div className="pd-two">
        <div><b>Why it matters</b>{p.why}</div>
        <div><b>How to fix</b>{p.fix}</div>
      </div>
      {p.elements.length > 0 && (
        <div className="pd-where">
          {p.elements.slice(0, MAX_ELEMENTS).map((el, i) => (
            <div key={i}>
              <span className="pd-sel">{el.node.selector}</span>
              <span className="pd-on"> - {wherePages(el.pages, pagesTotal, report)}</span>
              {el.node.note && <span className="pd-note"> ({el.node.note})</span>}
            </div>
          ))}
          {more > 0 && <div className="pd-more">+ {plural(more, 'more element')}. The full list is in the app and in the report file.</div>}
        </div>
      )}
    </div>
  );
}

export function ReportPrint({ report, problems, scores, overall }: { report: Report; problems: Problem[]; scores: CategoryScore[]; overall: number }) {
  const doc = useMemo(() => {
    const fixes = problems.filter((p) => p.kind === 'violation');
    const reviews = problems.filter((p) => p.kind === 'review');
    const okPages = report.pages.filter((p) => !p.error);
    const count = (s: Severity) => fixes.filter((p) => p.severity === s).reduce((a, p) => a + p.elements.length, 0);
    const legal = fixes.filter((p) => p.wcagLevel === 'A' || p.wcagLevel === 'AA').length;
    const first = [...fixes].sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || b.pages.length - a.pages.length).slice(0, 5);
    const broken = Object.entries(report.linkStatus ?? {}).filter(([, s]) => s.status >= 400 || s.status === 0);
    const foundOn = new Map<string, string[]>();
    if (broken.length) for (const p of report.pages) for (const l of p.links) if (foundOn.size < 50_000 || foundOn.has(l.href)) foundOn.set(l.href, [...(foundOn.get(l.href) ?? []), p.url]);
    const perPage = new Map<string, number>();
    for (const p of fixes) for (const pg of p.pages) perPage.set(pg.url, (perPage.get(pg.url) ?? 0) + 1);
    return { fixes, reviews, okPages, count, legal, first, broken, foundOn, perPage };
  }, [report, problems]);
  const { fixes, reviews, okPages, count, legal, first, broken, foundOn, perPage } = doc;
  const site = siteName(report);
  const total = okPages.length;
  const pct = Math.max(0, Math.min(100, overall));

  return createPortal(
    <div className="print-doc" lang="en">
      <header className="pd-head">
        <div>
          <div className="pd-kicker">Accessibility and website check</div>
          <h1>{site}</h1>
          <p>{fmtDate(report.createdAt)} | {plural(total, 'page')} scanned | {standardText(report.settings)}</p>
        </div>
        <div className="pd-ring" style={{ background: `conic-gradient(var(--pd-${tone(overall)}) 0 ${pct}%, #e3e9ec ${pct}% 100%)` }}>
          <div><b>{overall}</b><span>out of 100</span><em>{scoreWords(overall)}</em></div>
        </div>
      </header>

      <div className="pd-tiles">
        <div className="pd-tile pd-t1"><b>{n(count('critical'))}</b><span>Critical</span></div>
        <div className="pd-tile pd-t2"><b>{n(count('serious'))}</b><span>High priority</span></div>
        <div className="pd-tile pd-t3"><b>{n(legal)}</b><span>WCAG A/AA failure types</span></div>
        <div className="pd-tile pd-t4"><b>{n(reviews.length)}</b><span>For a person to check</span></div>
      </div>

      <h2>Score by area</h2>
      {scores.filter((s) => s.enabled).map((s) => (
        <div className="pd-bar" key={s.category}>
          <span>{s.label}</span>
          <div className="pd-track"><i className={'pd-' + tone(s.score)} style={{ width: Math.max(2, s.score) + '%' }} /></div>
          <b>{s.score}</b>
          <em>{s.grade}</em>
        </div>
      ))}

      {first.length > 0 && (
        <>
          <h2>Fix these first</h2>
          <div className="pd-first">
            {first.map((p) => (
              <div key={p.key}><span className={'pd-pill pd-' + p.severity}>{SEVERITY_INFO[p.severity].label}</span><span>{p.title}</span><small>{plural(p.pages.length, 'page')}</small></div>
            ))}
          </div>
        </>
      )}

      {(report.notes?.length ?? 0) > 0 && (
        <div className="pd-notes">
          <b>About this scan</b>
          {report.notes!.map((x, i) => <p key={i}>{x}</p>)}
        </div>
      )}
      <p className="pd-small">{DISCLAIMER_SHORT}</p>

      {fixes.length > 0 && <div className="pd-part"><b>Problems to fix</b><span>{plural(fixes.length, 'problem type')}</span></div>}
      {byLevel(fixes).map((g) => (
        <section key={g.id}>
          <div className="pd-sec"><h2>{g.title}</h2><span>{plural(g.items.length, 'problem type')}. {g.blurb}</span></div>
          {g.items.map((p) => <Card key={p.key} p={p} report={report} pagesTotal={total} />)}
        </section>
      ))}

      {reviews.length > 0 && (
        <section>
          <div className="pd-part"><b>For a person to check</b><span>{plural(reviews.length, 'item')}. A program cannot decide these.</span></div>
          {reviews.map((p) => <Card key={p.key} p={p} report={report} pagesTotal={total} />)}
        </section>
      )}

      {broken.length > 0 && (
        <section>
          <div className="pd-part"><b>Broken links</b><span>{plural(broken.length, 'address', 'addresses')}</span></div>
          <table className="pd-table">
            <thead><tr><th>Address</th><th>Result</th><th>Found on</th></tr></thead>
            <tbody>
              {broken.slice(0, MAX_LINKS).map(([u, s]) => {
                const on = foundOn.get(u) ?? [];
                return (
                  <tr key={u}>
                    <td>{u}</td>
                    <td>{s.status ? 'HTTP ' + s.status : 'No answer'}</td>
                    <td>{on.slice(0, 2).map((x) => shortUrl(x, report)).join(', ')}{on.length > 2 ? ` +${on.length - 2}` : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {broken.length > MAX_LINKS && <p className="pd-small">+ {plural(broken.length - MAX_LINKS, 'more address', 'more addresses')}. The full list is in the app and in the report file.</p>}
        </section>
      )}

      <section>
        <div className="pd-part"><b>Pages</b><span>{plural(report.pages.length, 'page')}</span></div>
        <table className="pd-table">
          <thead><tr><th>Page</th><th>Problem types</th></tr></thead>
          <tbody>
            {[...report.pages].sort((a, b) => (perPage.get(b.url) ?? 0) - (perPage.get(a.url) ?? 0)).slice(0, MAX_PAGES).map((p) => (
              <tr key={p.url}><td>{shortUrl(p.url, report)}</td><td>{p.error ? 'Could not be checked' : n(perPage.get(p.url) ?? 0)}</td></tr>
            ))}
          </tbody>
        </table>
        {report.pages.length > MAX_PAGES && <p className="pd-small">+ {plural(report.pages.length - MAX_PAGES, 'more page')}, with fewer problems than the ones shown. The full list is in the app and in the report file.</p>}
      </section>

      <p className="pd-small pd-made">Made with Site Accessibility Scanner, a free and open-source app.</p>
    </div>,
    document.body,
  );
}
