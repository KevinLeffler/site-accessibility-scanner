import { useEffect, useMemo, useState } from 'react';
import type { Report, Severity } from '../shared/types';
import { CATEGORY_INFO } from '../shared/types';
import { groupProblems, overallScore, scoreCategories, siteName, type Problem } from '../shared/report';
import { toMarkdown } from '../shared/markdown';
import { mailText, vendorMails, vendorPart } from '../shared/vendor';
import { listReports, loadReport } from '../scan/store';
import { dictionaryBlock, parseDictionary } from '../shared/dictionary';
import { addSiteWords, onSiteWords, removeSiteWord, siteKey, siteWords, spellWord } from '../scan/sitewords';
import { CAT_COLOR, CopyButton, fmtDate, Icon, SevBadge } from '../ui/common';

const short = (u: string) => u.replace('https://site.invalid/', '/');

/** The WCAG 3 guideline name for a problem, e.g. "Image alternatives". */
function wcag3Tag(p: Problem): string | undefined {
  return p.standards.find((s) => s.startsWith('WCAG 3 draft: '))?.slice(14).split(':')[0];
}

export function ProblemRow({ p, report }: { p: Problem; report: Report }) {
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(8);
  const bodyId = 'pb-' + p.key.replace(/[^a-z0-9]/gi, '');
  const one = () => {
    const sub: Report = { ...report, pages: report.pages.map((pg) => ({ ...pg, issues: pg.issues.filter((i) => i.rule === p.rule && i.kind === p.kind) })) };
    return toMarkdown(sub, { maxExamples: 25 });
  };
  const shared = p.elements.some((e) => e.pages.length > 1);
  const vendor = vendorPart(p);
  return (
    <div className="problem" data-open={open}>
      <button type="button" className="problem-head" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
        <span><SevBadge sev={p.severity} review={p.kind === 'review'} /></span>
        <span>
          <span className="t">{p.title}</span>
          <span className="meta">
            <span className="tag" style={{ color: CAT_COLOR[p.category] }}>{CATEGORY_INFO[p.category].label}</span>
            {report.settings.standard === 'wcag3' && wcag3Tag(p) ? (
              <span className="tag" title="WCAG 3 working draft">WCAG 3: {wcag3Tag(p)}</span>
            ) : (
              p.wcagLevel && <span className="tag">WCAG {p.wcagLevel}</span>
            )}
            {p.commonlyCited && <span className="tag tag-legal">Often in ADA letters</span>}
            {shared && <span className="tag">In a shared template</span>}
            {vendor !== 'none' && <span className="tag tag-vendor">{vendor === 'all' ? "Another company's code" : "Partly another company's code"}</span>}
          </span>
        </span>
        <span className="cnt">{p.elements.length.toLocaleString()} element{p.elements.length === 1 ? '' : 's'} on {p.pages.length.toLocaleString()} page{p.pages.length === 1 ? '' : 's'}</span>
        <span className="chev" aria-hidden="true"><Icon name="chevron" /></span>
      </button>
      {open && (
        <div className="problem-body" id={bodyId}>
          <div className="cols">
            <div>
              <h4>Why it matters</h4>
              <p>{p.why}</p>
              {p.standards.length > 0 && (
                <>
                  <h4>Standards</h4>
                  <div className="row" style={{ gap: 6 }}>{p.standards.map((s) => <span className="tag" key={s}>{s}</span>)}</div>
                </>
              )}
            </div>
            <div>
              <h4>How to fix</h4>
              <p>{p.fix}</p>
              <div className="row">
                <CopyButton text={one} label="Copy this fix for AI" done="Fix copied. Paste it into your coding agent." />
                {p.helpUrl && <a className="btn btn-sm btn-ghost" href={p.helpUrl} target="_blank" rel="noopener noreferrer">Learn more <Icon name="external" size={14} /><span className="sr-only">(opens in a new tab)</span></a>}
              </div>
            </div>
          </div>
          {p.rule === 'use-spelling' && <SpellingWords p={p} report={report} />}
          {vendor !== 'none' && <VendorEmails p={p} report={report} />}
          <h4>Where ({p.elements.length.toLocaleString()} distinct element{p.elements.length === 1 ? '' : 's'})</h4>
          {p.elements.slice(0, more).map((el, i) => (
            <div className="where" key={i}>
              <div className="el">
                <div className="row" style={{ gap: 8 }}>
                  <code className="sel grow">{el.node.selector}</code>
                  <CopyButton text={el.node.selector} label="Selector" className="btn btn-sm btn-ghost" />
                </div>
                {el.node.html && <pre>{el.node.html}</pre>}
                {el.node.note && <div className="note">{el.node.note}</div>}
              </div>
              <div className="where-page">
                <Icon name="file" size={15} />
                {el.pages.length > 1 ? (
                  <span><b>On {el.pages.length.toLocaleString()} pages</b> (shared template: fix once), e.g. <PageLink url={el.pages[0]} /></span>
                ) : (
                  <PageLink url={el.pages[0]} />
                )}
              </div>
            </div>
          ))}
          {p.elements.length > more && (
            <button className="btn btn-sm" type="button" style={{ marginTop: 10 }} onClick={() => setMore(more + 25)}>
              Show more ({(p.elements.length - more).toLocaleString()} left)
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** This finding is in another company's part of the page: an email to each company, ready to copy. */
function VendorEmails({ p, report }: { p: Problem; report: Report }) {
  const mails = useMemo(() => vendorMails(p, report), [p, report]);
  if (!mails.length) return null;
  return (
    <div className="vendor-mails">
      <h4>Ready-made email{mails.length === 1 ? '' : 's'} for the other compan{mails.length === 1 ? 'y' : 'ies'}</h4>
      <p className="muted">{vendorPart(p) === 'some' ? 'Some of these places are inside a tool from another company (their note says so). That part' : 'This part'} is not your code, so you cannot fix it yourself. It still counts in your score: visitors meet it on your site. Copy the email, paste it into your mail program, and add the company's address (look for Contact or Support on their website). Put your name at the end. If the name below is only a download network (a CDN) for a well-known code library, write to the people who make the library instead.</p>
      <ul className="vendor-list">
        {mails.map((m) => (
          <li key={m.host}>
            <div className="row">
              <span className="grow"><b>{m.host}</b> <span className="muted">{m.about}</span></span>
              <CopyButton text={mailText(m)} label="Copy email" done="Email copied. Paste it into your mail program." className="btn btn-sm" />
            </div>
            <details>
              <summary>Read the email<span className="sr-only"> for {m.host}</span></summary>
              <pre>{mailText(m)}</pre>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The flagged words, each with a button to add it to this site's own dictionary. */
function SpellingWords({ p, report }: { p: Problem; report: Report }) {
  const site = siteKey(report.pages[0]?.url ?? '');
  const [, bump] = useState(0);
  useEffect(() => onSiteWords(() => bump((n) => n + 1)), []);
  const counts = new Map<string, Set<string>>();
  for (const pg of p.pages)
    for (const n of pg.nodes) {
      const w = spellWord(n);
      if (w) (counts.get(w) ?? counts.set(w, new Set()).get(w)!).add(pg.url);
    }
  const words = [...counts.entries()].sort((a, b) => b[1].size - a[1].size || a[0].localeCompare(b[0]));
  if (!site) return null;
  return (
    <div className="spell-words">
      <h4>Words flagged ({words.length})</h4>
      <p className="muted">If a word is spelled right (a name, a trade word), add it to the dictionary for <b>{site}</b>. It will not be flagged on this site again.</p>
      {words.length > 0 && (
        <>
          <ul className="word-list">
            {words.map(([w, pages]) => (
              <li key={w}>
                <span className="grow"><b>{w}</b> <span className="muted">on {pages.size} page{pages.size === 1 ? '' : 's'}</span></span>
                <button type="button" className="btn btn-sm" onClick={() => addSiteWords(site, [w])}>Add to dictionary<span className="sr-only">: {w}</span></button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => addSiteWords(site, words.map(([w]) => w))}>Add all {words.length} words</button>
        </>
      )}
      <SiteDictionary site={site} />
    </div>
  );
}

/** Paste box and saved word list for one site's spelling dictionary. Used in reports and Scan options. */
export function SiteDictionary({ site, open }: { site: string; open?: boolean }) {
  const [, bump] = useState(0);
  useEffect(() => onSiteWords(() => bump((n) => n + 1)), []);
  const mine = siteWords(site);
  const [paste, setPaste] = useState('');
  const [pasteMsg, setPasteMsg] = useState('');
  const addPasted = () => {
    const got = parseDictionary(paste);
    if (!got.length) return setPasteMsg('No words found. Put one word on each line.');
    const had = new Set(mine);
    const fresh = got.filter((w) => !had.has(w));
    addSiteWords(site, got);
    setPaste('');
    setPasteMsg(`Added ${fresh.length} word${fresh.length === 1 ? '' : 's'}${got.length > fresh.length ? ` (${got.length - fresh.length} already there)` : ''}.`);
  };
  const box = (
    <>
      <p className="muted">Paste a list from your AI coding agent (or type words), one per line. A block that starts with <code>```site-dictionary</code> works as is.</p>
      <label htmlFor={'dict-paste-' + site} className="sr-only">Words to add to the dictionary for {site}</label>
      <textarea id={'dict-paste-' + site} rows={6} style={{ width: '100%' }} value={paste} onChange={(e) => { setPaste(e.target.value); setPasteMsg(''); }} placeholder={'One word per line: your brand, product names, words from your trade.'} />
      <div className="row" style={{ marginTop: 6 }}>
        <button type="button" className="btn btn-sm" onClick={addPasted} disabled={!paste.trim()}>Add these words</button>
        <span role="status" className="muted">{pasteMsg}</span>
      </div>
    </>
  );
  return (
    <>
      {open ? box : (
        <details style={{ marginTop: 12 }}>
          <summary>Paste in words</summary>
          {box}
        </details>
      )}
      {mine.length > 0 && (
        <details style={{ marginTop: 12 }}>
          <summary>Dictionary for {site} ({mine.length} word{mine.length === 1 ? '' : 's'})</summary>
          <div className="row" style={{ marginTop: 6 }}>
            <CopyButton text={dictionaryBlock(site, mine)} label="Copy list" done="List copied. Paste it into the scanner on another computer." className="btn btn-sm btn-ghost" />
          </div>
          <ul className="word-list">
            {mine.map((w) => (
              <li key={w}>
                <span className="grow">{w}</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => removeSiteWord(site, w)}>Remove<span className="sr-only">: {w}</span></button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function PageLink({ url }: { url: string }) {
  return url.startsWith('https://site.invalid') ? <span>{short(url)}</span> : <a href={url} target="_blank" rel="noopener noreferrer">{url}</a>;
}

export function PagesTable({ report, onPick }: { report: Report; onPick: (url: string) => void }) {
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(200);
  const rows = report.pages.filter((pg) => !q || (pg.url + ' ' + pg.title).toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <div className="filters">
        <label htmlFor="pq" className="sr-only">Search pages</label>
        <input id="pq" type="search" placeholder="Search pages" value={q} onChange={(e) => setQ(e.target.value)} />
        <span className="faint">{rows.length.toLocaleString()} page{rows.length === 1 ? '' : 's'}</span>
      </div>
      <div className="panel" style={{ padding: 0, overflow: 'auto' }}>
        <table className="data">
          <caption className="sr-only">Pages scanned</caption>
          <thead>
            <tr><th scope="col">Page</th><th scope="col" className="num-cell">Critical</th><th scope="col" className="num-cell">High</th><th scope="col" className="num-cell">Medium</th><th scope="col" className="num-cell">Low</th><th scope="col"><span className="sr-only">Action</span></th></tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((pg) => {
              const c = (s: Severity) => pg.issues.filter((i) => i.kind === 'violation' && i.severity === s).reduce((n, i) => n + Math.max(1, i.nodes.length), 0);
              return (
                <tr key={pg.url}>
                  <td className="url">
                    <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>{pg.title || '(no title)'}</div>
                    <div className="faint" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{short(pg.url)}</div>
                    {pg.error && <div style={{ color: 'var(--critical)' }}>{pg.error}</div>}
                  </td>
                  <td className="num-cell" style={{ color: c('critical') ? 'var(--critical)' : undefined }}>{c('critical')}</td>
                  <td className="num-cell" style={{ color: c('serious') ? 'var(--serious)' : undefined }}>{c('serious')}</td>
                  <td className="num-cell">{c('moderate')}</td>
                  <td className="num-cell">{c('minor')}</td>
                  <td>{!pg.error && <button className="btn btn-sm" type="button" onClick={() => onPick(pg.url)}>Show problems</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > limit && <button className="btn btn-sm" type="button" style={{ marginTop: 10 }} onClick={() => setLimit(limit + 500)}>Show more pages</button>}
    </>
  );
}

export function LinksTable({ report, broken }: { report: Report; broken: [string, { status: number; note?: string }][] }) {
  const checked = Object.keys(report.linkStatus ?? {}).length;
  const foundOn = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const p of report.pages) for (const l of p.links) m.set(l.href, [...(m.get(l.href) ?? []), p.url]);
    return m;
  }, [report]);
  if (!broken.length)
    return (
      <div className="empty">
        <div className="big" aria-hidden="true"><Icon name="check" size={40} /></div>
        <p>{checked ? `No broken links among ${checked.toLocaleString()} addresses checked.` : 'Links were not checked in this scan.'}</p>
      </div>
    );
  return (
    <div className="panel" style={{ padding: 0, overflow: 'auto' }}>
      <table className="data">
        <caption className="sr-only">Broken links</caption>
        <thead><tr><th scope="col">Address</th><th scope="col">Result</th><th scope="col">Found on</th></tr></thead>
        <tbody>
          {broken.slice(0, 1000).map(([u, s]) => {
            const on = foundOn.get(u) ?? [];
            return (
              <tr key={u}>
                <td className="url"><PageLink url={u} /></td>
                <td><span className={'badge ' + (s.status >= 400 ? 'sev-serious' : 'sev-review')}>{s.status ? 'HTTP ' + s.status : 'No answer'}</span> {s.note && <span className="faint">{s.note}</span>}</td>
                <td className="url faint">{on.slice(0, 3).map(short).join(', ')}{on.length > 3 ? ` +${on.length - 3}` : ''}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="faint" style={{ padding: '10px 14px', margin: 0, fontSize: '0.85rem' }}>{checked.toLocaleString()} addresses checked.{broken.length > 1000 ? ' Showing the first 1,000 broken ones; the fix plan has them all.' : ''}</p>
    </div>
  );
}

export async function previousScan(report: Report): Promise<string | null> {
  const site = siteName(report);
  const older = (await listReports()).filter((s) => s.site === site && s.id !== report.id && s.createdAt < report.createdAt);
  return older[0]?.id ?? null;
}

export function ChangeSincePrevious({ report, problems, prevId }: { report: Report; problems: Problem[]; prevId: string }) {
  const [prev, setPrev] = useState<Report | null>(null);
  useEffect(() => {
    loadReport(prevId).then(setPrev);
  }, [prevId]);
  // A scan that checked no pages has no score to compare with.
  if (!prev || !prev.pages.some((p) => !p.error)) return null;
  const before = new Set(groupProblems(prev).filter((p) => p.kind === 'violation').map((p) => p.key));
  const now = new Set(problems.map((p) => p.key));
  const fixed = [...before].filter((k) => !now.has(k)).length;
  const added = [...now].filter((k) => !before.has(k)).length;
  const prevScore = overallScore(scoreCategories(prev, groupProblems(prev)));
  const nowScore = overallScore(scoreCategories(report, groupProblems(report)));
  const diff = nowScore - prevScore;
  return (
    <div className="callout" style={{ marginBottom: 18, borderLeftColor: diff >= 0 ? 'var(--good)' : 'var(--serious)' }}>
      <p>
        <b>Since the last scan ({fmtDate(prev.createdAt)}):</b> score {diff >= 0 ? 'up' : 'down'} {Math.abs(diff)} ({prevScore} to {nowScore}). {fixed} problem type{fixed === 1 ? '' : 's'} gone, {added} new. <a href={'#/report/' + prev.id}>Open the old report</a>
      </p>
    </div>
  );
}
