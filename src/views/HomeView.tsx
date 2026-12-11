import { DISCLAIMER } from '../shared/disclaimer';
import { useEffect, useState } from 'react';
import type { Category } from '../shared/types';
import { CATEGORY_INFO, pageLimitText, speedText, standardText } from '../shared/types';
import { useScan } from '../scan/controller';
import { fmtDuration, SCOPE_LABEL } from '../scan/crawler';
import { listReports, parseReport, saveReport, type ReportSummary } from '../scan/store';
import { call, isDesktop } from '../desktop';
import { CAT_COLOR, CAT_ICON, fmtDate, go, Icon, scoreColor } from '../ui/common';
import { FilesForm, PasteForm } from './forms';

type Other = 'files' | 'paste' | 'open';

export function HomeView() {
  const scan = useScan();
  const [other, setOther] = useState<Other>('files');
  return (
    <section className="page">
      {scan.error && (
        <div className="callout bad" role="alert" style={{ marginBottom: 16 }}>
          <p>{scan.error}</p>
          <button type="button" className="btn btn-sm" onClick={scan.clearMessages}>OK</button>
        </div>
      )}
      {scan.blocked && (
        <div className="callout warn" role="alert" style={{ marginBottom: 16 }}>
          <p><b>This site does not let a web browser page read it.</b> That is a normal security setting. The desktop app does not have this limit; in this browser preview you can upload the site's files instead.</p>
          <button type="button" className="btn btn-sm" onClick={scan.clearMessages}>OK</button>
        </div>
      )}
      {scan.unfinished && (
        <div className="callout warn resume" role="status" style={{ marginBottom: 16 }}>
          <div className="grow">
            <p style={{ margin: 0 }}>
              <b>An unfinished scan of {new URL(scan.unfinished.start).host} can carry on.</b> {scan.unfinished.report.pages.length.toLocaleString()} pages were checked in {fmtDuration(scan.unfinished.elapsedMs)} ({SCOPE_LABEL[scan.unfinished.scope].toLowerCase()}), saved {fmtDate(scan.unfinished.savedAt)}.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={scan.resumeUnfinished}><Icon name="play" /> Resume scan</button>
          <button type="button" className="btn btn-ghost" onClick={() => { if (confirm('Throw away the unfinished scan?')) scan.discardUnfinished(); }}>Discard</button>
        </div>
      )}

      <div className="home-hero">
        <div>
          <h1>Check your website for accessibility problems</h1>
          <p className="lead">Type your address at the top and press <b>Start check</b>. Pick how much to check in the box at the start of the address bar. Big sites can take hours: you can pause, look at other reports, or close the app and carry on later.</p>
          <form className="scan-input" onSubmit={(e) => { e.preventDefault(); scan.startCheck(); }}>
            <label htmlFor="home-url" className="sr-only">Website address</label>
            <input id="home-url" type="text" inputMode="url" autoComplete="url" spellCheck={false} placeholder="https://www.your-business.com" value={scan.address} onChange={(e) => scan.setAddress(e.target.value)} />
            <button className="btn btn-primary btn-big" type="submit"><Icon name="play" /> Start check</button>
          </form>
          <p className="faint" style={{ marginTop: 8 }}>{SCOPE_LABEL[scan.scope]} | {standardText(scan.settings)} | {speedText(scan.settings.speed)} | {pageLimitText(scan.settings)} | <a href="#/options">Scan options</a></p>
        </div>
        <ol className="hero-points" aria-label="How it works">
          <li className="hero-point"><span className="num">1</span><div><b>Check</b><span>Every page, link and image on your site.</span></div></li>
          <li className="hero-point"><span className="num">2</span><div><b>Read the report</b><span>Problems sorted by what matters most.</span></div></li>
          <li className="hero-point"><span className="num">3</span><div><b>Fix with AI</b><span>A fix plan Claude Code or any coding agent can follow.</span></div></li>
        </ol>
      </div>

      <section className="panel" aria-labelledby="other-h" style={{ marginTop: 22 }}>
        <h2 id="other-h" style={{ fontSize: '1.05rem' }}>Other ways to check</h2>
        <div className="tabs" role="tablist" aria-label="Other ways to check">
          {([
            ['files', 'Site files', 'folder'],
            ['paste', 'Paste HTML', 'code'],
            ['open', 'Open a saved report', 'file'],
          ] as [Other, string, string][]).map(([id, label, icon]) => (
            <button key={id} type="button" role="tab" className="tab" aria-selected={other === id} onClick={() => setOther(id)}>
              <Icon name={icon} /> {label}
            </button>
          ))}
        </div>
        {other === 'files' && <FilesForm settings={scan.settings} onStart={scan.startQuick} />}
        {other === 'paste' && <PasteForm settings={scan.settings} onStart={scan.startQuick} />}
        {other === 'open' && <OpenReport />}
      </section>

      <RecentReports />
      <p className="disclaimer"><b>No guarantee.</b> {DISCLAIMER}</p>

      <section style={{ marginTop: 26 }} aria-labelledby="what-h">
        <h2 id="what-h" style={{ fontSize: '1.05rem' }}>What gets checked</h2>
        <div className="cat-tiles">
          {(Object.keys(CATEGORY_INFO) as Category[]).map((c) => (
            <div className="cat-tile" key={c}>
              <b>
                <span className="cat-icon" style={{ background: CAT_COLOR[c] + '22', color: CAT_COLOR[c] }}><Icon name={CAT_ICON[c]} size={16} /></span>
                {CATEGORY_INFO[c].label}
              </b>
              <span>{CATEGORY_INFO[c].blurb}</span>
            </div>
          ))}
        </div>
      </section>
    </section>
  );
}

export function OpenReport() {
  const [err, setErr] = useState('');
  const use = async (text: string | null | undefined) => {
    if (!text) return;
    try {
      const r = parseReport(text);
      await saveReport(r);
      go('report/' + r.id);
    } catch (e) {
      setErr(String((e as Error).message || e));
    }
  };
  return (
    <div className="stack">
      <p className="muted">Open a report file (.json) that someone sent you, that you saved earlier, or from a scheduled scan. It is added to your saved reports.</p>
      {isDesktop ? (
        <button type="button" className="btn btn-big" style={{ width: 'fit-content' }} onClick={() => call<string | null>('open_text_file').then(use).catch((e) => setErr(String(e)))}>
          <Icon name="file" /> Choose report file
        </button>
      ) : (
        <label className="btn btn-big" style={{ width: 'fit-content' }}>
          <Icon name="file" /> Choose report file
          <input type="file" accept=".json,application/json" className="sr-only" onChange={async (e) => use(await e.target.files?.[0]?.text())} />
        </label>
      )}
      <div role="alert" style={{ color: 'var(--critical)' }}>{err}</div>
    </div>
  );
}

function RecentReports() {
  const [list, setList] = useState<ReportSummary[]>([]);
  useEffect(() => {
    listReports().then((l) => setList(l.slice(0, 4)));
  }, []);
  if (!list.length) return null;
  return (
    <section style={{ marginTop: 26 }} aria-labelledby="recent-h">
      <div className="row" style={{ marginBottom: 10 }}>
        <h2 id="recent-h" className="grow" style={{ margin: 0, fontSize: '1.05rem' }}>Recent reports</h2>
        <a href="#/reports">All reports</a>
      </div>
      <div className="report-list">
        {list.map((r) => (
          <div className="report-item" key={r.id}>
            <div className="sc" style={{ background: 'var(--bg-2)', color: scoreColor(r.score), border: '1px solid var(--line)' }} aria-label={r.score < 0 ? 'No page could be checked' : `Score ${r.score}`}>{r.score < 0 ? '!' : r.score}</div>
            <div>
              <a className="name" href={'#/report/' + r.id}>{r.site}</a>
              <div className="muted" style={{ fontSize: '0.86rem' }}>{fmtDate(r.createdAt)} | {r.pages.toLocaleString()} page{r.pages === 1 ? '' : 's'} | {r.problems} problem type{r.problems === 1 ? '' : 's'}</div>
            </div>
            <div className="actions"><a className="btn btn-sm" href={'#/report/' + r.id}>Open</a></div>
          </div>
        ))}
      </div>
    </section>
  );
}
