import { useEffect, useRef, useState } from 'react';
import { useScan } from '../scan/controller';
import { fmtDuration } from '../scan/crawler';
import { speedText } from '../shared/types';
import { go, Icon } from '../ui/common';
import { call, isDesktop } from '../desktop';
import { listen } from '@tauri-apps/api/event';

const MORE_KEY = 'sitescan.progressMore';

const KEYBOARD_TEXT = { all: 'Every page', layouts: 'A few pages per layout', off: 'Off' } as const;

/** "/shop/boots/" for a page on the site being scanned. */
function shortPath(url?: string): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.pathname + u.search || '/';
  } catch {
    return url;
  }
}

function siteOf(label: string): string {
  try {
    return new URL(label).host;
  } catch {
    return label;
  }
}

const n = (v?: number) => (v ?? 0).toLocaleString();

/**
 * The site asks for proof that a person is visiting. The scan never answers that itself: the
 * person opens the check in a window, passes it there, and presses Done.
 */
function PersonCheck({ url, onDone }: { url: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = () => {
    setOpen(false);
    void call('browser_person_done').catch(() => {}).finally(onDone);
  };
  useEffect(() => {
    if (!isDesktop) return;
    // Closing the check window with its X means the same as Done.
    const off = listen('person-done', () => { setOpen(false); onDone(); });
    return () => void off.then((f) => f());
  }, [onDone]);
  const show = () => {
    setFailed(false);
    void call<boolean>('browser_person_open', { url }).then((ok) => (ok ? setOpen(true) : setFailed(true)), () => setFailed(true));
  };
  return (
    <span className="scanbar-note" role="alert">
      {open ? (
        <>Pass the check in the window that opened, then <button type="button" className="btn btn-primary scanbar-note-btn" onClick={done}>Done</button></>
      ) : (
        <>{siteOf(url)} wants proof that a person is visiting. The scan waits for you. <button type="button" className="btn btn-primary scanbar-note-btn" onClick={show}>Open the check</button>{failed && ' The window could not be opened. Press Resume to try the page again.'}</>
      )}
    </span>
  );
}

/** The site refused page after page: look at one in a window, leave them out, or try again. */
function Refused({ url, onRetry, onSkip }: { url: string; onRetry: () => void; onSkip: () => void }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = () => {
    setOpen(false);
    void call('browser_person_done').catch(() => {}).finally(onRetry);
  };
  useEffect(() => {
    if (!isDesktop) return;
    const off = listen('person-done', () => { setOpen(false); onRetry(); });
    return () => void off.then((f) => f());
  }, [onRetry]);
  const show = () => {
    setFailed(false);
    void call<boolean>('browser_person_open', { url }).then((ok) => (ok ? setOpen(true) : setFailed(true)), () => setFailed(true));
  };
  if (open) {
    return (
      <span className="scanbar-note" role="alert">
        Look at the page in the window that opened. If it asks you to prove you are a person, do that. Then press <button type="button" className="btn btn-primary scanbar-note-btn" onClick={done}>Done</button>
      </span>
    );
  }
  return (
    <span className="scanbar-note" role="alert">
      The site refused the last 5 pages. That is often bot protection, or pages only signed-in visitors may see.
      <button type="button" className="btn btn-primary scanbar-note-btn" onClick={onSkip}>Carry on without them</button>
      {isDesktop && url && <button type="button" className="btn scanbar-note-btn" onClick={show}>Open one in a window</button>}
      {' '}Resume asks for them once more.{failed && ' The window could not be opened.'}
    </span>
  );
}

/**
 * A part of the site at another address (shop.example.com) refused the scan. The scan did
 * not stop: this box says so, and lets the person pass that address's check or leave it out.
 */
function SubSiteBox({ ask, onAnswer }: { ask: { host: string; pages: number; check: boolean; url: string }; onAnswer: (host: string, again: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const again = () => onAnswer(ask.host, true);
  const done = () => {
    setOpen(false);
    void call('browser_person_done').catch(() => {}).finally(again);
  };
  useEffect(() => {
    if (!isDesktop) return;
    const off = listen('person-done', () => { setOpen(false); onAnswer(ask.host, true); });
    return () => void off.then((f) => f());
  }, [ask.host, onAnswer]);
  const show = () => {
    setFailed(false);
    void call<boolean>('browser_person_open', { url: ask.url }).then((ok) => (ok ? setOpen(true) : setFailed(true)), () => setFailed(true));
  };
  return (
    <div className="scan-popup" role="alertdialog" aria-labelledby="subsite-h" aria-describedby="subsite-p">
      <h2 id="subsite-h">{ask.host} {ask.check ? 'wants proof that a person is visiting' : 'refused the scan'}</h2>
      {open ? (
        <>
          <p id="subsite-p">Pass the check in the window that opened. Then press Done, and the scan checks those pages next.</p>
          <div className="row"><button type="button" className="btn btn-primary" onClick={done}>Done</button></div>
        </>
      ) : (
        <>
          <p id="subsite-p">
            This is a part of the site at its own address. Another company may run it (a shop or a booking service).
            {ask.pages > 0 ? ` Its ${ask.pages.toLocaleString()} page${ask.pages === 1 ? ' is' : 's are'} set aside as not scanned.` : ' Its pages are set aside as not scanned.'} <b>The scan has not stopped</b>: it carries on with the other pages.
          </p>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => onAnswer(ask.host, false)}>Leave it out</button>
            {isDesktop ? <button type="button" className="btn" onClick={show}>{ask.check ? 'Open the check' : 'Open a page in a window'}</button> : <button type="button" className="btn" onClick={again}>Try again</button>}
          </div>
          {failed && <p>The window could not be opened.</p>}
        </>
      )}
    </div>
  );
}

// The scan screen: a bar across the top, with the live page view under it.
export function ScanProgressView() {
  const scan = useScan();
  const s = scan.stats;
  const barRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [more, setMore] = useState(() => localStorage.getItem(MORE_KEY) === '1');
  const toggleMore = () => setMore((m) => {
    localStorage.setItem(MORE_KEY, m ? '0' : '1');
    return !m;
  });

  // Tell the page view how tall the bar is, so it sits just under it.
  useEffect(() => {
    const el = barRef.current;
    const ws = el?.closest('.workspace') as HTMLElement | null;
    if (!el || !ws) return;
    const ro = new ResizeObserver(() => ws.style.setProperty('--bar-h', el.offsetHeight + 'px'));
    ro.observe(el);
    return () => {
      ro.disconnect();
      ws.style.removeProperty('--bar-h');
    };
  }, []);

  // Same measure as the side panel and status bar: everything done (pages and links) of everything found.
  const pct = s && s.linksFound ? Math.min(s.phase === 'done' ? 100 : 99, Math.floor((s.linksDone / s.linksFound) * 100)) : 0;
  const saving = s?.phase === 'saving';
  const title = s?.paused ? 'Paused' : saving ? 'Building the report for' : 'Scanning';
  const f = s?.found;
  const links = s ? Math.max(0, s.linksFound - s.pagesFound) : 0;
  const linksDone = s ? Math.max(0, Math.min(links, s.linksDone - s.pagesDone)) : 0;

  return (
    <section className={'scanbar' + (s?.paused ? ' paused' : '')} ref={barRef} aria-labelledby="scanbar-title">
      <div className="scanbar-top">
        <span className="scanbar-pulse" aria-hidden="true" />
        <h1 id="scanbar-title" className="scanbar-title" tabIndex={-1} ref={titleRef}>
          {title} <b>{siteOf(scan.label)}</b>
          {s?.current && !saving && <span className="scanbar-path"> &middot; {shortPath(s.current)}</span>}
        </h1>
        {f && <span className="scanbar-chip crit">{n(f.critical)} critical</span>}
        {f && <span className="scanbar-chip high">{n(f.serious)} high</span>}
        {scan.canPause && (s?.paused ? (
          <button type="button" className="btn btn-primary" onClick={scan.resume}><Icon name="play" /> Resume</button>
        ) : (
          <button type="button" className="btn" onClick={scan.pause} disabled={saving}><Icon name="pause" /> Pause</button>
        ))}
        <button type="button" className="btn" onClick={() => {
          if (confirm('Stop now and build the report from what was checked so far?')) scan.stop();
          // Cancelled: move focus off Stop, so a stray Enter or Space cannot open this box again.
          else titleRef.current?.focus();
        }} disabled={saving}>
          <Icon name="stop" /> Stop and see results
        </button>
      </div>
      <div className="scanbar-meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Scan progress">
        <i style={{ width: pct + '%' }} />
      </div>
      <div className="scanbar-row">
        <span><b>{n(s?.pagesDone)}</b> of {n(s?.pagesFound)} pages</span>
        {links > 0 && <span><b>{n(linksDone)}</b> of {n(links)} links</span>}
        <span><b>{fmtDuration(s?.elapsedMs ?? 0)}</b> running</span>
        <span>{s?.remainingMs != null ? <><b>~{fmtDuration(s.remainingMs)}</b> to go</> : 'working out the time left'}</span>
        {s?.slowed && !s.paused && <span className="scanbar-note">The site asked for a break, so the scan slowed down.</span>}
        {s?.paused && !s.needsSignIn && !s.needsPerson && !s.keepsRefusing && <span className="scanbar-note">Nothing is lost. Press Resume to carry on.</span>}
        {s?.keepsRefusing && <Refused url={s.refusedUrl ?? ''} onRetry={scan.resume} onSkip={scan.skipRefused} />}
        {s?.needsPerson && <PersonCheck url={s.personUrl ?? ''} onDone={scan.resume} />}
        {s?.needsSignIn && (
          <span className="scanbar-note" role="alert">
            The website signed the scan out. <button type="button" className="linklike" onClick={() => go('options')}>Open Scan options</button>, sign in again, then press Resume.
          </span>
        )}
        <button type="button" className="scanbar-more" aria-expanded={more} aria-controls="scanbar-drawer" onClick={toggleMore}>
          {more ? 'Less' : 'More details'} <span className={"scanbar-chev" + (more ? " up" : "")}><Icon name="chevron" /></span>
        </button>
      </div>
      {scan.scheduled && <p className="scanbar-sched">Scheduled scan. This window closes by itself when the report is saved{scan.scheduled.email ? ' and emailed' : ''}.</p>}
      {more && (
        <div className="scanbar-drawer" id="scanbar-drawer">
          <div>
            <h2>Found so far</h2>
            {f ? (
              <ul className="scanbar-tally">
                <li><span><i className="scanbar-dot" style={{ background: 'var(--critical)' }} /> Critical</span><b>{n(f.critical)}</b></li>
                <li><span><i className="scanbar-dot" style={{ background: 'var(--serious)' }} /> High</span><b>{n(f.serious)}</b></li>
                <li><span><i className="scanbar-dot" style={{ background: 'var(--moderate)' }} /> Medium</span><b>{n(f.moderate)}</b></li>
                <li><span><i className="scanbar-dot" style={{ background: 'var(--minor)' }} /> Low</span><b>{n(f.minor)}</b></li>
                <li><span><i className="scanbar-dot" style={{ background: 'var(--review)' }} /> Needs manual review</span><b>{n(f.review)}</b></li>
              </ul>
            ) : <p className="faint">Shown when the report is ready.</p>}
          </div>
          <div>
            <h2>Just checked</h2>
            {s?.recent?.length ? (
              <ul className="scanbar-recent">
                {s.recent.map((r) => (
                  <li key={r.url}>
                    <span className="mono" title={r.url}>{shortPath(r.url)}</span>
                    {r.mustFix ? <b className="crit">{n(r.mustFix)} critical</b> : <span className="faint">{r.total ? n(r.total) + ' other' : 'none'}</span>}
                  </li>
                ))}
              </ul>
            ) : <p className="faint">No pages finished yet.</p>}
          </div>
          <div>
            <h2>This scan</h2>
            <dl className="scanbar-facts">
              <dt>Type</dt><dd>{scan.scanType}</dd>
              {s?.level && <><dt>Standard</dt><dd>{s.level}</dd></>}
              <dt>Start page</dt><dd title={scan.label}>{scan.label}</dd>
              {s?.speed != null && <><dt>Speed</dt><dd>{speedText(s.speed).replace(/ speed$/, '').replace(/^./, (c) => c.toUpperCase())}</dd></>}
              {s?.keyboard && <><dt>Keyboard test</dt><dd>{KEYBOARD_TEXT[s.keyboard]}</dd></>}
            </dl>
            <p className="faint scanbar-tip">You can open other reports while this runs. Your computer stays awake.</p>
          </div>
        </div>
      )}
      {s?.subAsk && <SubSiteBox key={s.subAsk.host} ask={s.subAsk} onAnswer={scan.answerSub} />}
    </section>
  );
}
