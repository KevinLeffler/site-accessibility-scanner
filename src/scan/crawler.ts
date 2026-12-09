// Whole-site scan built for long runs (hours, thousands of pages).
// - Rust downloads pages and checks links (several at once, no browser limits).
// - Each page is checked in a locked-down frame by the same checker as before.
// - Pause / resume; a resume point is saved to disk every few minutes so a
//   crash, restart or power cut does not lose the work.
// - Memory and report size stay small: repeated problem elements are shared,
//   and link lists are only kept for links that turned out broken.

import type { LinkInfo, PageResult, Report, ScanSettings, Severity } from '../shared/types';
import { pageLimit } from '../shared/types';
import type { Issue } from '../shared/types';
import { finalizeReport, makeReport, nodeKey, ruleIssue } from '../shared/report';
import { cookieIssues } from './cookies';
import { NodeInterner, packReport, unpackReport, type PackedReport } from '../shared/pack';
import { call, isDesktop, type FetchResult, type LinkStatusRow } from '../desktop';
import { BlockedError, loadEngineSource, KeyboardPlan, scanHtml } from './runner';
import type { Sheet } from './source';

export type Scope = 'site' | 'folder' | 'page' | 'links';

export const SCOPE_LABEL: Record<Scope, string> = {
  site: 'Whole site',
  folder: 'This folder only',
  page: 'One page',
  links: 'Page + its links',
};

export interface CrawlStats {
  pagesDone: number;
  pagesFound: number;
  linksDone: number;
  linksFound: number;
  elapsedMs: number;
  remainingMs: number | null;
  status: string;
  /** The site pushed back, so the scanner slowed itself down. */
  slowed?: boolean;
  current?: string;
  paused: boolean;
  phase: 'starting' | 'pages' | 'links' | 'saving' | 'done';
  /** Problems found so far: distinct elements by priority, and kinds of "needs manual review". */
  found?: FoundSoFar;
  /** The last few pages checked, newest first. */
  recent?: RecentPage[];
  /** The settings this scan runs with, for the progress screen. */
  speed?: number;
  keyboard?: ScanSettings['keyboard'];
  level?: string;
}

export type FoundSoFar = Record<Severity | 'review', number>;
export interface RecentPage { url: string; mustFix: number; total: number }

const RECENT_PAGES = 5;

/**
 * Adds one page's problems to the running tally and returns the page's own counts.
 * Counts distinct elements, as the report does: a header link on every page counts once.
 */
export function tallyPage(page: PageResult, found: FoundSoFar, seen: Set<string>, settings: ScanSettings): { mustFix: number; total: number } {
  let mustFix = 0;
  let total = 0;
  for (const i of page.issues) {
    const sev = i.severity;
    const nodes = i.nodes.length ? i.nodes : [{ selector: '', html: '' }];
    total += nodes.length;
    if (i.kind !== 'review' && sev === 'critical') mustFix += nodes.length;
    // "Needs manual review" counts kinds of problem, as the report's top box does.
    if (i.kind === 'review') {
      if (!seen.has('review|' + i.rule)) {
        seen.add('review|' + i.rule);
        found.review++;
      }
      continue;
    }
    for (const n of nodes) {
      const k = i.rule + '|' + nodeKey(n);
      if (seen.has(k)) continue;
      seen.add(k);
      found[sev]++;
    }
  }
  return { mustFix, total };
}

interface Occurrence {
  page: string;
  selector: string;
  html: string;
  type: LinkInfo['type'];
}

/** Everything needed to carry on after a restart. */
export interface CrawlCheckpoint {
  kind: 'site-scan-checkpoint';
  start: string;
  scope: Scope;
  settings: ScanSettings;
  report: PackedReport;
  queue: { url: string; depth: number }[];
  seen: string[];
  linkQueue: string[];
  linkSeen: string[];
  occ: Record<string, Occurrence[]>;
  elapsedMs: number;
  savedAt: string;
}

const NON_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|avif|ico|bmp|tiff?|zip|rar|7z|gz|tgz|mp4|m4v|mp3|wav|webm|mov|avi|docx?|xlsx?|pptx?|csv|txt|xml|json|js|mjs|css|woff2?|ttf|otf|eot|exe|msi|dmg|apk|rss|atom)$/i;
const NOISE_PARAMS = /^(utm_[a-z]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|_gl|ref|ref_|_pos|_sid|_ss|_psq|_v|variant|srsltid|igshid)$/i;
const LINK_BATCH = 24;
const CHECKPOINT_EVERY_MS = 90_000;

/** Same page, same address: drops #parts, tracking tags and index.html. */
export function normalizeUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    const keep = [...x.searchParams.entries()].filter(([k]) => !NOISE_PARAMS.test(k)).sort(([a], [b]) => a.localeCompare(b));
    x.search = '';
    for (const [k, v] of keep) x.searchParams.append(k, v);
    x.pathname = x.pathname.replace(/\/index\.html?$/i, '/');
    return x.href;
  } catch {
    return u;
  }
}

async function browserFetch(url: string): Promise<FetchResult> {
  try {
    const r = await fetch(url, { redirect: 'follow', credentials: 'omit' });
    const type = r.headers.get('content-type') || '';
    const html = /html/i.test(type) || !type ? await r.text() : null;
    return { status: r.status, finalUrl: r.url || url, contentType: type, html, bytes: html?.length ?? 0 };
  } catch {
    return { status: 0, finalUrl: url, contentType: '', html: null, bytes: 0, error: 'blocked' };
  }
}

export class Crawler {
  private report: Report;
  private queue: { url: string; depth: number }[] = [];
  private seen = new Set<string>();
  private linkQueue: string[] = [];
  private linkSeen = new Set<string>();
  private occ = new Map<string, Occurrence[]>();
  private interner = new NodeInterner();
  private paused = false;
  private stopped = false;
  private resumeWaiters: (() => void)[] = [];
  private runStarted = 0;
  private elapsedBefore = 0;
  private lastCheckpoint = 0;
  private status = 'Starting...';
  private current = '';
  private phase: CrawlStats['phase'] = 'starting';
  private linksDone = 0;
  private found: FoundSoFar = { critical: 0, serious: 0, moderate: 0, minor: 0, review: 0 };
  private recent: RecentPage[] = [];
  private foundKeys = new Set<string>();
  private cookiesSeen = new Set<string>();
  private origin: string;
  private folder: string;

  constructor(
    private start: string,
    private scope: Scope,
    private settings: ScanSettings,
    private host: () => HTMLElement | null,
    private onStats: (s: CrawlStats) => void,
    resume?: CrawlCheckpoint,
  ) {
    this.start = normalizeUrl(start);
    const s = new URL(this.start);
    this.origin = s.origin;
    this.folder = s.pathname.replace(/[^/]*$/, '');
    if (resume) {
      this.report = unpackReport(resume.report);
      for (const p of this.report.pages) this.interner.intern(p);
      this.queue = resume.queue;
      this.seen = new Set(resume.seen);
      this.linkQueue = resume.linkQueue;
      this.linkSeen = new Set(resume.linkSeen);
      this.occ = new Map(Object.entries(resume.occ));
      this.elapsedBefore = resume.elapsedMs;
      this.linksDone = this.report.pages.length + Object.keys(this.report.linkStatus ?? {}).length;
      for (const p of this.report.pages) this.notePage(p);
    } else {
      this.report = makeReport('url', this.start, settings);
      this.queue = [{ url: this.start, depth: 0 }];
      this.seen.add(this.start);
    }
  }

  get stats(): CrawlStats {
    const pagesDone = this.report.pages.length;
    const pagesFound = Math.min(this.seen.size, pageLimit(this.settings));
    const linksFound = pagesFound + this.linkSeen.size;
    const linksDone = Math.min(this.linksDone, linksFound);
    const elapsedMs = this.elapsedBefore + (this.runStarted && !this.paused ? Date.now() - this.runStarted : 0);
    const rate = linksDone > 5 ? elapsedMs / linksDone : null;
    return {
      pagesDone,
      pagesFound,
      linksDone,
      linksFound,
      elapsedMs,
      remainingMs: rate ? Math.max(0, (linksFound - linksDone) * rate) : null,
      status: this.status,
      current: this.current,
      paused: this.paused,
      phase: this.phase,
      slowed: this.slowed,
      found: { ...this.found },
      recent: this.recent.slice(),
      speed: this.settings.speed,
      keyboard: this.settings.keyboard ?? 'all',
      level: (this.settings.standard === 'wcag3' ? 'WCAG 3 draft, aiming for ' : 'WCAG 2.2 ') + (this.settings.wcagLevel || 'AA'),
    };
  }

  private notePage(page: PageResult) {
    const c = tallyPage(page, this.found, this.foundKeys, this.settings);
    this.recent.unshift({ url: page.url, ...c });
    if (this.recent.length > RECENT_PAGES) this.recent.length = RECENT_PAGES;
  }

  private emit() {
    this.onStats(this.stats);
  }

  pause() {
    if (this.paused || this.stopped) return;
    this.elapsedBefore += Date.now() - this.runStarted;
    this.paused = true;
    this.status = 'Paused';
    this.emit();
    void this.checkpoint();
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    this.runStarted = Date.now();
    this.resumeWaiters.splice(0).forEach((f) => f());
    this.emit();
  }

  /** Stops and keeps what was found so far. */
  stop() {
    this.stopped = true;
    this.resume();
  }

  private async gate() {
    while (this.paused && !this.stopped) await new Promise<void>((r) => this.resumeWaiters.push(r));
  }

  private inScope(u: URL, depth: number): boolean {
    if (u.origin !== this.origin) return false;
    if (NON_PAGE.test(u.pathname)) return false;
    switch (this.scope) {
      case 'page':
        return false;
      case 'links':
        return depth < 1;
      case 'folder':
        return u.pathname.startsWith(this.folder);
      default:
        return true;
    }
  }

  private css = new Map<string, string | null>();
  /** Untouched text of this site's style sheets, for the CSS checks (dropped once checked). */
  private rawCss = new Map<string, string>();

  private async loadCss(html: string, pageUrl: string) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const base = (() => { try { return new URL(doc.querySelector('base[href]')?.getAttribute('href') ?? pageUrl, pageUrl).href; } catch { return pageUrl; } })();
    const hrefs = [...doc.querySelectorAll('link[rel~="stylesheet"][href]')].map((l) => { try { return new URL(l.getAttribute('href')!, base).href; } catch { return ''; } }).filter((h) => h && !this.css.has(h));
    for (const href of hrefs.slice(0, 20)) {
      const text = await call<string | null>('fetch_text', { url: href }).catch(() => null);
      if (text != null && new URL(href).origin === this.origin && this.rawCss.size < 200) this.rawCss.set(href, text);
      // Make url(...) inside the sheet point at the right place once it sits in the page.
      this.css.set(href, text == null ? null : text.replace(/url\(\s*(['"]?)(?!data:|https?:|\/\/|#)([^'")]+)\1\s*\)/gi, (_m, q, u) => { try { return `url(${q}${new URL(u, href).href}${q})`; } catch { return _m; } }));
      if (this.css.size > 400) this.css.delete(this.css.keys().next().value!);
    }
  }

  /** This site's style sheet files used by the page that have not been checked yet in this scan. */
  private sheetsChecked = new Set<string>();
  private async newSheets(html: string, pageUrl: string): Promise<Sheet[]> {
    if (!this.settings.categories.includes('standards') && !this.settings.categories.includes('compatibility')) return [];
    const out: Sheet[] = [];
    for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
      if (!/rel=["']?[^"'>]*stylesheet/i.test(m[0])) continue;
      const href = /href=["']?([^"' >]+)/i.exec(m[0])?.[1]?.replace(/&amp;/g, '&');
      if (!href) continue;
      let abs: string;
      try { abs = new URL(href, pageUrl).href; } catch { continue; }
      if (new URL(abs).origin !== this.origin || this.sheetsChecked.has(abs)) continue;
      // Desktop already downloaded it with the page's styles; the browser version fetches it here.
      const text = this.rawCss.get(abs) ?? (isDesktop ? null : await this.getText(abs));
      if (text == null) continue;
      this.sheetsChecked.add(abs);
      this.rawCss.delete(abs);
      out.push({ href: abs, text });
    }
    return out;
  }

  private async getText(url: string): Promise<string | null> {
    if (isDesktop) return call<string | null>('fetch_text', { url }).catch(() => null);
    try {
      const r = await fetch(url, { credentials: 'omit' });
      return r.ok ? await r.text() : null;
    } catch {
      return null;
    }
  }

  /** robots.txt, llms.txt and sitemap: can AI search and agents find and read the site? */
  private async siteChecks(): Promise<Issue[]> {
    const out: Issue[] = [];
    const robots = await this.getText(this.origin + '/robots.txt');
    const AI_BOTS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended', 'CCBot', 'Bytespider', 'meta-externalagent'];
    if (robots && /user-agent/i.test(robots)) {
      // Split into groups of User-agent lines followed by rules.
      const blocked = new Set<string>();
      let agents: string[] = [];
      let inRules = false;
      for (const raw of robots.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, '').trim();
        const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
        if (!m) continue;
        const [, key, value] = m;
        if (/^user-agent$/i.test(key)) {
          if (inRules) { agents = []; inRules = false; }
          agents.push(value.trim());
        } else {
          inRules = true;
          if (/^disallow$/i.test(key) && value.trim() === '/') for (const a of agents) blocked.add(a.toLowerCase());
        }
      }
      const hit = AI_BOTS.filter((b) => blocked.has(b.toLowerCase()) || blocked.has('*'));
      if (hit.length)
        out.push(ruleIssue('ai-robots-blocks-ai', [{ selector: 'robots.txt', html: `User-agent: ${hit[0]}\nDisallow: /`, note: `Blocked: ${blocked.has('*') ? 'every crawler (User-agent: *)' : hit.join(', ')}` }]));
    }
    const llms = await this.getText(this.origin + '/llms.txt');
    if (!llms || /<html/i.test(llms.slice(0, 500))) out.push(ruleIssue('ai-no-llms-txt', [{ selector: '/llms.txt', html: '', note: this.origin + '/llms.txt was not found' }]));
    const sitemapListed = !!robots && /^\s*sitemap\s*:/im.test(robots);
    if (!sitemapListed) {
      const sm = await this.getText(this.origin + '/sitemap.xml');
      if (!sm || !/<(urlset|sitemapindex)/i.test(sm)) out.push(ruleIssue('ai-no-sitemap', [{ selector: '/sitemap.xml', html: '', note: 'No /sitemap.xml and no Sitemap: line in robots.txt' }]));
    }
    return out;
  }

  private slowed = false;
  private lastBrowserFetch = 0;

  /** Requests per second to the same website (the speed limit). */
  private get speed(): number {
    return Math.min(20, Math.max(0.2, this.settings.speed ?? 1));
  }

  private async fetchPage(url: string): Promise<FetchResult> {
    if (isDesktop) return call<FetchResult>('fetch_page', { url }); // Rust keeps to the speed limit
    const wait = this.lastBrowserFetch + 1000 / this.speed - Date.now();
    this.lastBrowserFetch = Date.now() + Math.max(0, wait);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    return browserFetch(url);
  }

  private handleLinks(pageUrl: string, depth: number, links: LinkInfo[]) {
    for (const l of links) {
      const u = normalizeUrl(l.href);
      let parsed: URL;
      try {
        parsed = new URL(u);
      } catch {
        continue;
      }
      if (l.type === 'a' && this.inScope(parsed, depth)) {
        if (!this.seen.has(u) && this.seen.size < pageLimit(this.settings)) {
          this.seen.add(u);
          this.queue.push({ url: u, depth: depth + 1 });
        }
        if (this.seen.has(u)) {
          this.remember(u, pageUrl, l);
          continue;
        }
      }
      if (!this.settings.checkLinks || !this.settings.categories.includes('links')) continue;
      this.remember(u, pageUrl, l);
      if (!this.linkSeen.has(u) && !this.seen.has(u)) {
        this.linkSeen.add(u);
        this.linkQueue.push(u);
      }
    }
  }

  /** Keeps the first few places each address is used, to point at broken ones later. */
  private remember(url: string, page: string, l: LinkInfo) {
    const list = this.occ.get(url);
    const o = { page, selector: l.selector, html: l.html.slice(0, 160), type: l.type };
    if (!list) this.occ.set(url, [o]);
    else if (list.length < 5 && !list.some((x) => x.page === page)) list.push(o);
  }

  private async linkWorker() {
    while (!this.stopped) {
      await this.gate();
      if (!this.linkQueue.length) {
        if (this.pagesFinished) return;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      const batch = this.linkQueue.splice(0, LINK_BATCH);
      let rows: LinkStatusRow[] = [];
      if (isDesktop) rows = await call<LinkStatusRow[]>('check_links', { urls: batch, concurrency: Math.max(2, Math.ceil(this.speed * 2)) }).catch(() => []);
      else
        rows = await Promise.all(
          batch.map(async (url) => {
            try {
              if (new URL(url).origin === this.origin) return { url, status: (await fetch(url, { method: 'HEAD' })).status };
              await fetch(url, { mode: 'no-cors' });
              return { url, status: 200, note: 'reachable' };
            } catch {
              return { url, status: 0, note: 'did not answer' };
            }
          }),
        );
      for (const r of rows) this.report.linkStatus![r.url] = r.note ? { status: r.status, note: r.note } : { status: r.status };
      this.linksDone += batch.length;
      if (this.phase === 'links') this.status = `Checking links: ${this.linkQueue.length} left`;
      this.emit();
    }
  }

  private pagesFinished = false;
  private kb?: KeyboardPlan;

  async run(): Promise<Report> {
    this.runStarted = Date.now();
    this.lastCheckpoint = Date.now();
    this.phase = 'pages';
    await loadEngineSource().catch(() => {});
    if (isDesktop) await call('set_speed', { perSecond: this.speed }).catch(() => {});
    const siteIssues = this.report.pages.length === 0 && this.settings.categories.includes('ai') ? this.siteChecks() : Promise.resolve([] as Issue[]);
    // Download a few pages ahead, but never more at once than the speed limit allows for.
    const prefetch = this.speed >= 3 ? 4 : 2;
    if (isDesktop) void call('keep_awake', { on: true }).catch(() => {});
    const linkWorkers = [this.linkWorker(), this.linkWorker()];
    const inflight = new Map<string, Promise<{ item: { url: string; depth: number }; res: FetchResult }>>();
    let ticks = 0;
    const tick = setInterval(() => {
      if (isDesktop && ++ticks % 5 === 0)
        void call<[number, number]>('speed_status').then(([now, chosen]) => { this.slowed = now > chosen * 1.5; }, () => {});
      this.emit();
    }, 1000);
    try {
      while (!this.stopped && (this.queue.length || inflight.size)) {
        await this.gate();
        while (inflight.size < prefetch && this.queue.length && this.report.pages.length + inflight.size < pageLimit(this.settings)) {
          const item = this.queue.shift()!;
          inflight.set(item.url, this.fetchPage(item.url).then((res) => ({ item, res })));
        }
        if (!inflight.size) break;
        const { item, res } = await Promise.race(inflight.values());
        inflight.delete(item.url);
        await this.gate();
        if (this.stopped) break;
        this.report.linkStatus![item.url] = res.status ? { status: res.status } : { status: 0, note: res.error ?? 'could not connect' };
        if (!res.html || res.status >= 400) {
          this.linksDone++;
          if (this.report.pages.length === 0 && !this.queue.length && !inflight.size) {
            if (!isDesktop && res.error === 'blocked') throw new BlockedError(item.url);
            this.report.pages.push({
              url: item.url, title: '', scannedAt: new Date().toISOString(), status: res.status,
              error: res.status ? `The server answered HTTP ${res.status}.` : `Could not load: ${res.error ?? 'no answer'}`,
              issues: [], links: [], stats: { elements: 0, images: 0, links: 0, forms: 0 },
            });
          }
          continue;
        }
        const finalUrl = normalizeUrl(res.finalUrl || item.url);
        if (new URL(finalUrl).origin !== this.origin) continue; // redirected off the site
        this.current = finalUrl;
        this.status = 'Checking ' + finalUrl;
        this.emit();
        const host = this.host();
        if (!host) throw new Error('The scan window closed.');
        // Desktop: fetch the page's style sheets once each (they count toward the speed limit)
        // and put them in the page, so the checker can read every style rule.
        if (isDesktop) await this.loadCss(res.html, finalUrl);
        const page = await scanHtml(res.html, finalUrl, this.settings, host, isDesktop ? (href) => this.css.get(href) ?? null : undefined, await this.newSheets(res.html, finalUrl), (this.kb ??= new KeyboardPlan(this.settings, this.report.pages)));
        page.status = res.status;
        page.stats.bytes = res.bytes;
        if (res.cookies?.length && this.settings.categories.includes('privacy')) page.issues.push(...cookieIssues(res.cookies, finalUrl, this.cookiesSeen));
        this.interner.intern(page);
        this.handleLinks(finalUrl, item.depth, page.links);
        page.links = [];
        this.report.pages.push(page);
        this.notePage(page);
        this.linksDone++;
        this.status = 'Downloading ' + (this.queue[0]?.url ?? '...');
        this.emit();
        if (Date.now() - this.lastCheckpoint > CHECKPOINT_EVERY_MS) await this.checkpoint();
      }
      this.pagesFinished = true;
      if (!this.stopped && this.linkQueue.length) {
        this.phase = 'links';
        this.status = `Checking links: ${this.linkQueue.length} left`;
        this.emit();
      }
      await Promise.all(linkWorkers);
    } finally {
      clearInterval(tick);
      this.pagesFinished = true;
      if (isDesktop) void call('keep_awake', { on: false }).catch(() => {});
    }
    this.phase = 'saving';
    this.status = 'Building the report...';
    this.emit();
    if (this.stopped) this.report.notes!.push(`The scan was stopped early after ${this.report.pages.length} pages.`);
    if (this.settings.maxPages > 0 && this.seen.size >= this.settings.maxPages) this.report.notes!.push(`Stopped at the page limit (${this.settings.maxPages} pages). Raise it in Scan options to check more.`);
    if (!isDesktop) this.report.notes!.push('From a browser, links to other sites can only be checked for "does the site answer". The desktop app checks them fully.');
    this.report.notes!.push(`Scan took ${fmtDuration(this.stats.elapsedMs)}.`);
    // Put back the places broken addresses are used, so the report can point at them.
    const byUrl = new Map(this.report.pages.map((p) => [p.url, p]));
    for (const [url, st] of Object.entries(this.report.linkStatus!)) {
      if (!(st.status >= 400 || st.status === 0)) continue;
      for (const o of this.occ.get(url) ?? []) {
        const pg = byUrl.get(o.page);
        pg?.links.push({ href: url, text: '', selector: o.selector, html: o.html, type: o.type });
      }
    }
    // Whole-site checks (robots.txt, llms.txt, sitemap) go on the start page.
    const extra = await siteIssues.catch(() => [] as Issue[]);
    if (extra.length && this.report.pages[0]) this.report.pages[0].issues.push(...extra);
    finalizeReport(this.report);
    if (isDesktop) void call('checkpoint_clear').catch(() => {});
    this.phase = 'done';
    this.emit();
    return this.report;
  }

  private async checkpoint() {
    this.lastCheckpoint = Date.now();
    if (!isDesktop) return;
    const cp: CrawlCheckpoint = {
      kind: 'site-scan-checkpoint',
      start: this.start,
      scope: this.scope,
      settings: this.settings,
      report: packReport(this.report),
      queue: this.queue,
      seen: [...this.seen],
      linkQueue: this.linkQueue,
      linkSeen: [...this.linkSeen],
      occ: Object.fromEntries(this.occ),
      elapsedMs: this.stats.elapsedMs,
      savedAt: new Date().toISOString(),
    };
    await call('checkpoint_save', { json: JSON.stringify(cp) }).catch(() => {});
  }
}

export function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h} hour${h === 1 ? '' : 's'} ${m} min${m === 1 ? '' : 's'}`;
  if (m) return `${m} min${m === 1 ? '' : 's'} ${sec} sec${sec === 1 ? '' : 's'}`;
  return `${sec} sec${sec === 1 ? '' : 's'}`;
}

export async function loadCheckpoint(): Promise<CrawlCheckpoint | null> {
  if (!isDesktop) return null;
  try {
    const raw = await call<string | null>('checkpoint_load');
    const cp = raw ? (JSON.parse(raw) as CrawlCheckpoint) : null;
    return cp?.kind === 'site-scan-checkpoint' ? cp : null;
  } catch {
    return null;
  }
}
