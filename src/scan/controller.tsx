// Holds the running scan for the whole app, so a 6-hour scan keeps going
// while you look at old reports, and so a scheduled run can finish by itself.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Report, ScanSettings } from '../shared/types';
import { Crawler, loadCheckpoint, normalizeUrl, SCOPE_LABEL, type CrawlCheckpoint, type CrawlStats, type Scope } from './crawler';
import { BlockedError, type ScanProgress } from './runner';
import { listReports, loadReport, loadSettings, reportFileText, saveReport, saveSettings } from './store';
import { call, isDesktop, type EmailSettings, type LaunchJob } from '../desktop';
import { toMarkdown, toFullList, planCut, FIX_PLAN_FILE, FULL_LIST_FILE } from '../shared/markdown';
import { compareReports, notifyContent } from '../shared/notify';
import { siteName } from '../shared/report';
import { go } from '../ui/common';
import { answerTool, handOffFiles, reportScore, type HandOff, type ToolCall } from './agent';
import { pagesChecked } from '../shared/report';

/** A short job that is not a site crawl (uploaded files, pasted HTML). */
export interface QuickJob {
  label: string;
  scanType: string;
  run: (host: HTMLElement, onProgress: (p: ScanProgress) => void, signal: AbortSignal) => Promise<Report>;
}

interface Ctx {
  address: string;
  setAddress: (s: string) => void;
  scope: Scope;
  setScope: (s: Scope) => void;
  settings: ScanSettings;
  setSettings: (s: ScanSettings) => void;
  running: boolean;
  stats: CrawlStats | null;
  label: string;
  scanType: string;
  canPause: boolean;
  error: string | null;
  blocked: string | null;
  clearMessages: () => void;
  startCheck: (url?: string) => void;
  startQuick: (job: QuickJob) => void;
  pause: () => void;
  resume: () => void;
  /** "The site keeps refusing": leave those pages out and carry on without asking again. */
  skipRefused: () => void;
  /** "Part of the site is at another address. Scan it too?" */
  answerSub: (host: string, yes: boolean) => void;
  stop: () => void;
  unfinished: CrawlCheckpoint | null;
  resumeUnfinished: () => void;
  discardUnfinished: () => void;
  registerHost: (el: HTMLDivElement | null) => void;
  scheduled: LaunchJob | null;
  /** The app knows whether it was started for a scheduled scan (scheduled is then final). */
  launchChecked: boolean;
  dialogOpen: boolean;
  setDialogOpen: (b: boolean) => void;
}

const ScanContext = createContext<Ctx>(null as unknown as Ctx);
export const useScan = () => useContext(ScanContext);

export function ScanProvider({ children }: { children: ReactNode }) {
  const [address, setAddressState] = useState(() => localStorage.getItem('sitescan.lastUrl') || '');
  const [scope, setScope] = useState<Scope>(() => (localStorage.getItem('sitescan.scope') as Scope) || 'site');
  const [settings, setSettingsState] = useState<ScanSettings>(() => ({ ...loadSettings(), maxPages: loadSettings().maxPages ?? 0 }));
  const [running, setRunning] = useState(false);
  const [stats, setStats] = useState<CrawlStats | null>(null);
  const [label, setLabel] = useState('');
  const [scanType, setScanType] = useState('');
  const [canPause, setCanPause] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [unfinished, setUnfinished] = useState<CrawlCheckpoint | null>(null);
  const [scheduled, setScheduled] = useState<LaunchJob | null>(null);
  const [launchChecked, setLaunchChecked] = useState(!isDesktop);
  const [dialogOpen, setDialogOpen] = useState(true);
  const host = useRef<HTMLDivElement | null>(null);
  const crawler = useRef<Crawler | null>(null);
  const abort = useRef<AbortController | null>(null);
  const busy = useRef(false);

  const setAddress = (s: string) => {
    setAddressState(s);
    localStorage.setItem('sitescan.lastUrl', s);
  };
  const setSettings = (s: ScanSettings) => {
    setSettingsState(s);
    saveSettings(s);
  };
  useEffect(() => localStorage.setItem('sitescan.scope', scope), [scope]);

  const finish = useCallback(async (report: Report, job: LaunchJob | null) => {
    const size = await saveReport(report);
    await handOff(report);
    if (job) await finishScheduled(report, job);
    setRunning(false);
    busy.current = false;
    crawler.current = null;
    if (size < 0) setError('The report could not be saved. Use Save report to keep it.');
    sessionStorage.setItem('sitescan.lastId', report.id);
    go('report/' + report.id);
  }, []);

  const runCrawl = useCallback(
    (start: string, sc: Scope, st: ScanSettings, resumeFrom?: CrawlCheckpoint, job: LaunchJob | null = null) => {
      if (busy.current) return;
      busy.current = true;
      setError(null);
      setBlocked(null);
      setRunning(true);
      setDialogOpen(true);
      setCanPause(true);
      setLabel(start);
      setScanType(SCOPE_LABEL[sc]);
      setUnfinished(null);
      go('scan');
      const c = new Crawler(start, sc, st, () => host.current, setStats, resumeFrom, !!job);
      crawler.current = c;
      c.run()
        .then((r) => finish(r, job))
        .catch((e) => {
          busy.current = false;
          setRunning(false);
          crawler.current = null;
          if (e instanceof BlockedError) setBlocked(e.url);
          else setError(String((e as Error)?.message || e));
          go('');
        });
    },
    [finish],
  );

  const startCheck = (url?: string) => {
    let u = (url ?? address).trim();
    if (!u) return setError('Type your website address first, for example https://www.your-business.com');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try {
      new URL(u);
    } catch {
      return setError('That does not look like a web address. Example: https://www.your-business.com');
    }
    setAddress(u);
    runCrawl(normalizeUrl(u), scope, settings);
  };

  const startQuick = (job: QuickJob) => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    setRunning(true);
    setDialogOpen(true);
    setCanPause(false);
    setLabel(job.label);
    setScanType(job.scanType);
    go('scan');
    const ctrl = new AbortController();
    abort.current = ctrl;
    const t0 = Date.now();
    const wait = () => new Promise<HTMLElement>((res) => { const f = () => (host.current ? res(host.current) : setTimeout(f, 30)); f(); });
    wait()
      .then((h) =>
        job.run(h, (p) => setStats({
          pagesDone: p.done, pagesFound: p.total, linksDone: p.done, linksFound: Math.max(p.total, 1), elapsedMs: Date.now() - t0,
          remainingMs: null, status: p.phase === 'links' ? 'Checking links' : 'Checking ' + (p.current ?? ''), current: p.current, paused: false,
          phase: p.phase === 'done' ? 'done' : p.phase,
        }), ctrl.signal),
      )
      .then((r) => finish(r, null))
      .catch((e) => {
        busy.current = false;
        setRunning(false);
        setError(String((e as Error)?.message || e));
        go('');
      });
  };

  // Started for an AI agent (--mcp): answer its tool calls, one at a time, for as long as the app runs.
  useEffect(() => {
    if (!isDesktop || mcpStarted) return;
    mcpStarted = true;
    const checkPage = async (url: string, st: ScanSettings) => {
      while (!host.current) await new Promise((r) => setTimeout(r, 30));
      const c = new Crawler(normalizeUrl(url), 'page', st, () => host.current, () => {}, undefined, true);
      c.noCheckpoint = true;
      return c.run();
    };
    void (async () => {
      let reply: { id: number; text: string; isError: boolean } | null = null;
      for (;;) {
        // null = the app was not started for an agent. { idle } = no call yet: ask again.
        let next: (ToolCall & { idle?: boolean }) | null;
        try {
          next = await call<(ToolCall & { idle?: boolean }) | null>('mcp_next', { reply });
        } catch {
          await new Promise((r) => setTimeout(r, 1000));
          continue;
        }
        if (!next) return;
        reply = null;
        if (next.idle) continue;
        const answer = await answerTool(next, checkPage);
        reply = { id: next.id, text: answer.text, isError: !!answer.isError };
      }
    })();
  }, []);

  // Offer to carry on with a scan that did not finish last time; run a scheduled job.
  useEffect(() => {
    if (!isDesktop) return;
    (async () => {
      const job = await call<LaunchJob | null>('launch_job').catch(() => null);
      setLaunchChecked(true);
      if (job) {
        setScheduled(job);
        const st: ScanSettings = { ...loadSettings(), maxPages: job.pages, wcagLevel: (['A', 'AA', 'AAA'].includes(job.level) ? job.level : 'AA') as ScanSettings['wcagLevel'] };
        setTimeout(() => runCrawl(normalizeUrl(job.url), (job.scope as Scope) || 'site', st, undefined, job), 300);
        return;
      }
      setUnfinished(await loadCheckpoint());
    })();
  }, [runCrawl]);

  const value: Ctx = {
    address, setAddress, scope, setScope, settings, setSettings, running, stats, label, scanType, canPause, error, blocked,
    clearMessages: () => { setError(null); setBlocked(null); },
    startCheck, startQuick,
    pause: () => crawler.current?.pause(),
    resume: () => crawler.current?.resume(),
    skipRefused: () => crawler.current?.skipRefused(),
    answerSub: (host, yes) => crawler.current?.answerSub(host, yes),
    stop: () => { crawler.current?.stop(); abort.current?.abort(); },
    unfinished,
    resumeUnfinished: () => unfinished && runCrawl(unfinished.start, unfinished.scope, unfinished.settings, unfinished),
    discardUnfinished: () => { setUnfinished(null); void call('checkpoint_clear').catch(() => {}); },
    registerHost: (el) => { host.current = el; },
    scheduled, launchChecked, dialogOpen, setDialogOpen,
  };
  return <ScanContext.Provider value={value}>{children}</ScanContext.Provider>;
}

/** One loop answers the agent's calls, also when React runs the effect twice. */
let mcpStarted = false;

/**
 * After a scan of a website: when the owner picked a folder for this site, write the fix
 * plan and the report there, and start the owner's command (see agent.rs).
 */
async function handOff(report: Report) {
  if (!isDesktop || report.source.mode !== 'url') return;
  const log = (t: string) => call('log_line', { text: 'hand-off ' + siteName(report) + ': ' + t }).catch(() => {});
  try {
    const settings = await call<{ rules: unknown[] }>('agent_settings_load');
    if (!settings.rules?.length) return;
    const out = await call<HandOff>('agent_hand_off', {
      site: siteName(report), checked: pagesChecked(report) > 0, score: reportScore(report), files: await handOffFiles(report),
    });
    if (out.folder) void log(`files written to ${out.folder}` + (out.started ? `, command started (output: ${out.log})` : out.note ? `, ${out.note}` : ''));
  } catch (e) {
    void log('failed: ' + String((e as Error)?.message || e));
  }
}

/** After a scheduled scan: save the files, send email / chat message, close the app. */
async function finishScheduled(report: Report, job: LaunchJob) {
  const log = (t: string) => call('log_line', { text: 'scheduled ' + job.url + ': ' + t }).catch(() => {});
  try {
    void log(`scan done, ${report.pages.length} pages`);
    const site = siteName(report);
    const prevSummary = (await listReports()).find((s) => s.site === site && s.id !== report.id && s.createdAt < report.createdAt);
    const before = prevSummary ? await loadReport(prevSummary.id) : null;
    const msg = notifyContent(report, compareReports(report, before));
    const full = planCut(report) > 0;
    const md = toMarkdown(report, { fullList: full });
    const fullList = full ? [{ name: FULL_LIST_FILE, content: toFullList(report) }] : [];
    const json = reportFileText(report);
    const stamp = report.createdAt.slice(0, 16).replace(/[:T]/g, '-');
    await call('write_outputs', {
      folder: job.out ?? null,
      site,
      files: [
        { name: FIX_PLAN_FILE, content: md },
        ...fullList,
        { name: `report-${stamp}.json`, content: json },
        { name: 'summary.txt', content: msg.text },
      ],
    });
    void log('files written');
    const settings = await call<EmailSettings>('email_settings_load');
    if (job.email && settings.host && settings.to) {
      await call('email_send', {
        settings, subject: msg.subject, html: msg.html, text: msg.text,
        files: [{ name: FIX_PLAN_FILE, content: md }, ...fullList, { name: `report-${site}.json`, content: json }],
      }).then(() => log('email sent'), (e) => log('email failed: ' + e));
    }
    if (settings.webhook) await call('webhook_send', { url: settings.webhook, text: msg.chat }).then(() => log('chat sent'), (e) => log('chat failed: ' + e));
  } catch (e) {
    await log('failed: ' + String((e as Error)?.message || e));
  } finally {
    setTimeout(() => void call('quit').catch(() => {}), 1500);
  }
}
