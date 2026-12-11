import { useEffect, useRef, useState } from 'react';
import { go, Icon, ToastProvider, useRoute } from './ui/common';
import { ScanProvider, useScan } from './scan/controller';
import { SCOPE_LABEL, type Scope } from './scan/crawler';
import { DESKTOP, PHONE, OTHER_WIDTHS } from './scan/runner';
import { appVersion, isDesktop, releasesUrl, reportProblemUrl, supportUrl } from './desktop';
import { HomeView } from './views/HomeView';
import { ScanProgressView } from './views/ScanProgressView';
import { OptionsView } from './views/OptionsView';
import { ReportView } from './views/ReportView';
import { ReportsView } from './views/ReportsView';
import { ScheduleView } from './views/ScheduleView';
import { GuideView } from './views/GuideView';
import { UpdateBanner, useUpdate } from './UpdateBanner';
import { WhatsNew } from './whatsNew';

const INSTALLER = 'download/SiteAccessibilityScanner-setup.exe';

const TITLES: Record<string, string> = {
  '': 'Start',
  scan: 'Scan in progress',
  options: 'Scan options',
  reports: 'Saved reports',
  report: 'Report',
  schedule: 'Scheduled scans',
  guide: 'Guide',
};

const SCOPES: { id: Scope; label: string }[] = [
  { id: 'site', label: 'Whole site' },
  { id: 'folder', label: 'This folder only' },
  { id: 'page', label: 'One page' },
  { id: 'links', label: 'Page + its links' },
];

export function App() {
  return (
    <ToastProvider>
      <ScanProvider>
        <Shell />
      </ScanProvider>
    </ToastProvider>
  );
}

function Shell() {
  const route = useRoute();
  const top = route[0] ?? '';
  const scan = useScan();
  const [update, setUpdate] = useUpdate(isDesktop);
  const banner = !isDesktop || (update && !scan.scheduled);
  useEffect(() => {
    document.title = `${TITLES[top] ?? 'Start'} | Site Accessibility Scanner`;
  }, [top]);

  let view;
  switch (top) {
    case 'scan':
      view = scan.running ? <ScanProgressView /> : <HomeView />;
      break;
    case 'options':
      view = <OptionsView />;
      break;
    case 'report':
      view = <ReportView id={route[1] ?? ''} />;
      break;
    case 'reports':
      view = <ReportsView />;
      break;
    case 'schedule':
      view = <ScheduleView />;
      break;
    case 'guide':
      view = <GuideView />;
      break;
    default:
      view = <HomeView />;
  }

  return (
    <div className={'shell' + (banner ? ' preview' : '')}>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
        Skip to main content
      </a>
      {!isDesktop && <PreviewBanner />}
      {isDesktop && update && <UpdateBanner update={update} onClose={() => setUpdate(null)} />}
      <Toolbar />
      <Sidebar top={top} reportId={top === 'report' ? route[1] : undefined} />
      <main id="main" tabIndex={-1} className={'workspace' + (top === 'scan' && scan.running ? ' scanning' : '')}>
        <PreviewStage mini={top !== 'scan'} />
        <div className="workspace-inner">{view}</div>
      </main>
      <StatusBar />
      <WhatsNew />
    </div>
  );
}

/** Shown only when the screens are opened in a web browser instead of the desktop app. */
function PreviewBanner() {
  const [ready, setReady] = useState<boolean | null>(null);
  useEffect(() => {
    fetch(INSTALLER, { method: 'HEAD' }).then((r) => setReady(r.ok), () => setReady(false));
  }, []);
  return (
    <div className="preview-banner" role="note">
      <Icon name="device" />
      <span className="grow">
        <b>This is a preview in your web browser.</b> Site Accessibility Scanner is a desktop app for Windows, Mac and Linux. Long scans, pause and resume, scheduling and email only work in the app.
      </span>
      {ready ? (
        <a className="btn btn-primary btn-sm" href={INSTALLER} download>
          <Icon name="download" /> Get the Windows app
        </a>
      ) : (
        <span className="faint">The Windows installer has not been built yet.</span>
      )}
    </div>
  );
}

function Toolbar() {
  const scan = useScan();
  return (
    <header className="toolbar">
      <a className="brand" href="#/" aria-label="Site Accessibility Scanner, start page">
        <span className="brand-mark" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#062823" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="10.5" cy="10.5" r="6" />
            <path d="m15 15 5 5M8 10.7l1.8 1.8 3.2-3.5" />
          </svg>
        </span>
        <span className="brand-name">Site Accessibility Scanner</span>
      </a>
      <form className="address" onSubmit={(e) => { e.preventDefault(); scan.startCheck(); }} role="search" aria-label="Website to check">
        <label htmlFor="scope" className="sr-only">How much to check</label>
        <select id="scope" className="scope-select" value={scan.scope} onChange={(e) => scan.setScope(e.target.value as Scope)} disabled={scan.running}>
          {SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <span className="address-divider" aria-hidden="true" />
        <Icon name="globe" />
        <label htmlFor="address" className="sr-only">Website address</label>
        <input
          id="address"
          type="text"
          inputMode="url"
          autoComplete="url"
          spellCheck={false}
          placeholder="Type your website address, e.g. https://www.your-business.com"
          value={scan.address}
          onChange={(e) => scan.setAddress(e.target.value)}
          disabled={scan.running}
        />
      </form>
      <button className="btn btn-primary" type="button" onClick={() => (scan.running ? go('scan') : scan.startCheck())}>
        <Icon name={scan.running ? 'clock' : 'play'} /> {scan.running ? 'View scan' : 'Start check'}
      </button>
    </header>
  );
}

function Sidebar({ top }: { top: string; reportId?: string }) {
  const scan = useScan();
  const s = scan.stats;
  const pct = s && s.linksFound ? Math.min(99, Math.floor((s.linksDone / s.linksFound) * 100)) : 0;
  const nav = (path: string, label: string, icon: string, hint?: string) => (
    <a href={'#/' + path} className="rail-link" aria-current={top === path || (path === 'reports' && top === 'report') || (path === '' && top === 'scan') ? 'page' : undefined}>
      <span className="rail-icon" aria-hidden="true"><Icon name={icon} /></span>
      <span className="rail-text">
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
    </a>
  );
  return (
    <nav className="sidebar rail" aria-label="Main">
      <div className="rail-group">
        <span className="rail-heading">Check</span>
        {nav('', 'New scan', 'search', 'A site, files or HTML')}
        {nav('options', 'Scan options', 'gear', 'Rules, speed, pages')}
      </div>
      <div className="rail-group">
        <span className="rail-heading">Results</span>
        {nav('reports', 'Reports', 'list', 'Saved scans and fix plans')}
      </div>
      <div className="rail-group">
        <span className="rail-heading">Automate</span>
        {nav('schedule', 'Schedule', 'clock', 'Timed scans, email, chat')}
      </div>
      <div className="rail-group">
        <span className="rail-heading">Help</span>
        {nav('guide', 'Guide', 'book', 'How it all works')}
      </div>
      <div className="side-foot">
        {scan.running ? (
          <button type="button" className="rail-scan" onClick={() => go('scan')}>
            <span className="rail-scan-top"><b>{s?.paused ? 'Scan paused' : 'Scanning'}</b><span>{pct}%</span></span>
            <span className="rail-scan-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></span>
            <small>{(s?.pagesDone ?? 0).toLocaleString()} pages checked</small>
          </button>
        ) : (
          <>
            <span className="pill"><span className="dot" aria-hidden="true" /> Free and open source</span>
            <a className="support-link" href={supportUrl} target="_blank" rel="noreferrer">
              <img src="./ko-fi-button.svg" width={223} height={30} alt="Support me on Ko-fi (opens in your browser)" />
            </a>
          </>
        )}
        {!isDesktop && <span className="faint" style={{ fontSize: '0.78rem' }}>Browser preview. Get the desktop app for long scans.</span>}
      </div>
    </nav>
  );
}

/** Room for the one-line caption over each screen, the gap between the two screens, and the size cards under them. */
const CAPTION = 28;
const GAP = 18;
const GAP_Y = 12;
const CARDS = 74;
const SIZE_CARDS = [
  { key: 'desktop', name: 'Desktop', width: DESKTOP.width, icon: 'monitor' },
  { key: 'laptop', name: 'Laptop', width: OTHER_WIDTHS[0], icon: 'laptop' },
  { key: 'tablet', name: 'Tablet', width: OTHER_WIDTHS[1], icon: 'tablet' },
  { key: 'phone', name: 'Phone', width: PHONE.width, icon: 'phone' },
] as const;

/** The frames pages are checked in. Big under the scan bar, small in a corner elsewhere. */
function PreviewStage({ mini }: { mini: boolean }) {
  const scan = useScan();
  const ref = useRef<HTMLDivElement>(null);
  // The two screens: each is drawn at its real size (a 1920 x 1080 monitor, a 320 wide phone)
  // and shrunk to fit, so the layout is the one a visitor with that screen gets.
  const [fit, setFit] = useState({ h: 400, left: 0 });
  useEffect(() => {
    scan.registerHost(ref.current);
    return () => scan.registerHost(null);
  }, [scan]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (mini) return setFit({ h: (w * DESKTOP.height) / DESKTOP.width, left: 0 });
      // Both screens get the same height: as tall as fits, under their one-line captions.
      const ratio = DESKTOP.width / DESKTOP.height + PHONE.width / PHONE.height;
      const height = Math.max(120, Math.min(h - CAPTION - CARDS - GAP_Y, (w - GAP) / ratio));
      setFit({ h: height, left: Math.max(0, (w - GAP - height * ratio) / 2) });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [mini]);
  const dw = (fit.h * DESKTOP.width) / DESKTOP.height;
  const pw = (fit.h * PHONE.width) / PHONE.height;
  const full = scan.running && !mini;
  const top = mini ? 0 : CAPTION;
  const sizes = scan.stats?.sizes;
  const phoneOn = scan.stats?.sizesOn !== false;
  const sizesEvery = scan.stats?.sizesEvery === true;
  return (
    <div className={'preview-stage' + (scan.running ? (mini ? ' mini' : ' full') : ' idle')} onClick={() => mini && scan.running && go('scan')}>
      <div ref={ref} className="preview-host" aria-hidden="true">
        {full && (
          <div className="preview-cap" style={{ left: fit.left, width: dw }}>
            <i /><b>Desktop</b> {DESKTOP.width} &times; {DESKTOP.height}
            <span className="preview-cap-url">&middot; {scan.stats?.current || scan.label}</span>
          </div>
        )}
        <div className="preview-screen desktop" style={{ left: fit.left, top, width: dw, height: fit.h, ['--fit' as string]: dw / DESKTOP.width }} />
        {full && <div className="preview-cap" style={{ left: fit.left + dw + GAP, width: pw }}><i /><b>Phone</b> {PHONE.width} wide</div>}
        <div className="preview-screen phone" style={{ left: fit.left + dw + GAP, top, width: pw, height: fit.h, ['--fit' as string]: pw / PHONE.width }} />
        {/* A second page checked at the same time: laid out at the same real sizes, never shown. */}
        <div className="preview-spare" data-lane="1">
          <div className="preview-screen desktop" style={{ left: fit.left, top, width: dw, height: fit.h, ['--fit' as string]: dw / DESKTOP.width }} />
          <div className="preview-screen phone" style={{ left: fit.left + dw + GAP, top, width: pw, height: fit.h, ['--fit' as string]: pw / PHONE.width }} />
        </div>
      </div>
      {full && sizes && (
        <ul className="size-cards" style={{ top: top + fit.h + GAP_Y }} aria-label="Screen sizes checked">
          {SIZE_CARDS.map((c) => {
            const t = sizes[c.key];
            const every = c.key === 'desktop' || c.key === 'phone' || sizesEvery;
            const off = c.key !== 'desktop' && !phoneOn;
            return (
              <li key={c.key} className={'size-card' + (every && !off ? ' every' : '')}>
                <div className="size-card-head">
                  <Icon name={c.icon} size={22} />
                  <b>{c.name}</b> <span>{c.width} wide</span>
                  <em>{off ? 'off' : every ? 'every page' : '3 pages per layout'}</em>
                </div>
                <div className="size-card-num">
                  <b>{t.pages.toLocaleString()}</b> page{t.pages === 1 ? '' : 's'}
                  {c.key !== 'desktop' && <span> &middot; {t.problems.toLocaleString()} {t.problems === 1 ? 'problem' : 'problems'} only this size shows</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {scan.running && mini && <span className="preview-label">Scan running. Click to see it.</span>}
    </div>
  );
}

function StatusBar() {
  const scan = useScan();
  const s = scan.stats;
  const pct = s && s.linksFound ? Math.min(s.phase === 'done' ? 100 : 99, Math.floor((s.linksDone / s.linksFound) * 100)) : 0;
  return (
    <footer className="statusbar">
      <span className="grow status-text" aria-live="off">
        {scan.running && s ? (s.paused ? 'Paused' : s.status) : scan.scheduled ? 'Scheduled scan' : 'Ready'}
      </span>
      {scan.running && <span className="status-meta">{SCOPE_LABEL[scan.scope] && scan.scanType}</span>}
      <span className="status-bar" aria-hidden="true"><i style={{ width: (scan.running ? pct : 0) + '%' }} /></span>
      <a className="status-version" href={reportProblemUrl} target="_blank" rel="noreferrer">
        Report a problem<span className="sr-only"> (opens GitHub in your browser)</span>
      </a>
      <a className="status-version" href={`${releasesUrl}/tag/v${appVersion}`} target="_blank" rel="noreferrer">
        Version {appVersion}<span className="sr-only"> (opens in your browser)</span>
      </a>
    </footer>
  );
}
