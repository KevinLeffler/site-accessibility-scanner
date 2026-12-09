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
import { BlockedError, loadEngineSource, KeyboardPlan, PhonePlan, scanHtml } from './runner';
import type { Sheet } from './source';
import { inspectPdf, pdfProblems, type PdfFacts } from './pdf';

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
  /** The sitemap pages are already in the queue. */
  sitemapsRead?: boolean;
  /** Pages only the sitemap lists, waiting behind the linked pages (scans with a page limit). */
  later?: string[];
}

const NON_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|avif|ico|bmp|tiff?|zip|rar|7z|gz|tgz|mp4|m4v|mp3|wav|webm|mov|avi|docx?|xlsx?|pptx?|csv|txt|xml|json|js|mjs|css|woff2?|ttf|otf|eot|exe|msi|dmg|apk|rss|atom)$/i;
const NOISE_PARAMS = /^(utm_[a-z]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|_gl|ref|ref_|_pos|_sid|_ss|_psq|_v|variant|srsltid|igshid)$/i;
const LINK_BATCH = 24;
const CHECKPOINT_EVERY_MS = 90_000;
/** Most sitemap files read in one scan (a sitemap can point at more sitemaps). */
const MAX_SITEMAPS = 50;
const MAX_PDFS = 100;
const MAX_PDF_REFS = 200;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const IP_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/;

/** A site's name without "www.": example.com and www.example.com are the same site. */
function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

const decodeXml = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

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
  /** The site's main address. Follows the start page if it sends visitors somewhere else. */
  private origin!: string;
  /** The site's name without "www.", and its port: http, https, www and no-www are one site. */
  private siteHost!: string;
  private sitePort!: string;
  private folder!: string;
  /** Pages already checked, by final address: two addresses can lead to the same page. */
  private done = new Set<string>();
  /** Addresses on the site that sent the scanner to another website (not checked). */
  private leftSite: string[] = [];
  private sitemapsRead = false;
  /** Pages only the sitemap lists, used after the linked pages when there is a page limit. */
  private later: string[] = [];

  constructor(
    private start: string,
    private scope: Scope,
    private settings: ScanSettings,
    private host: () => HTMLElement | null,
    private onStats: (s: CrawlStats) => void,
    resume?: CrawlCheckpoint,
  ) {
    this.start = normalizeUrl(start);
    this.setSite(new URL(this.start));
    if (resume) {
      this.report = unpackReport(resume.report);
      for (const p of this.report.pages) this.done.add(p.url);
      // Older resume points have no flag; their queue was built without the sitemap, so leave it be.
      this.sitemapsRead = resume.sitemapsRead ?? true;
      this.later = resume.later ?? [];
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

  private setSite(u: URL) {
    this.origin = u.origin;
    this.siteHost = bareHost(u.hostname);
    this.sitePort = u.port;
    this.folder = u.pathname.replace(/[^/]*$/, '');
  }

  /**
   * 'main' = the site itself, however the address is written (http or https, with or
   * without www). 'sub' = a sub-site such as shop.example.com. null = another website.
   */
  private siteOf(u: URL): 'main' | 'sub' | null {
    if (!/^https?:$/.test(u.protocol)) return null;
    // A port typed in the address (a test server) has to match.
    if (u.port !== this.sitePort) return null;
    const h = bareHost(u.hostname);
    if (h === this.siteHost) return 'main';
    if (this.settings.subdomains !== false && !IP_HOST.test(this.siteHost) && h.endsWith('.' + this.siteHost)) return 'sub';
    return null;
  }

  /** One address per page: other spellings of the main site (http://, no www) become its real address. */
  private canon(u: URL): string {
    if (u.origin === this.origin || this.siteOf(u) !== 'main') return u.href;
    const main = new URL(this.origin);
    const x = new URL(u.href);
    x.protocol = main.protocol;
    x.host = main.host;
    return x.href;
  }

  /** The start address sends visitors somewhere else: that is the site to check. */
  private moveTo(final: URL) {
    const from = new URL(this.start);
    this.seen.delete(this.start);
    this.setSite(final);
    this.start = final.href;
    this.seen.add(this.start);
    this.report.source.target = this.start;
    if (bareHost(from.host) !== bareHost(final.host))
      this.report.notes!.push(`${from.host} sends visitors to ${final.host}, so ${final.host} is the site that was checked.`);
  }

  private inScope(u: URL, depth: number): boolean {
    const kind = this.siteOf(u);
    if (!kind) return false;
    if (NON_PAGE.test(u.pathname)) return false;
    switch (this.scope) {
      case 'page':
        return false;
      case 'links':
        return depth < 1;
      case 'folder':
        return kind === 'main' && u.pathname.startsWith(this.folder);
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
      if (text != null && this.siteOf(new URL(href)) && this.rawCss.size < 200) this.rawCss.set(href, text);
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
      if (!this.siteOf(new URL(abs)) || this.sheetsChecked.has(abs)) continue;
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

  /** A linked file as bytes (a PDF). null if it did not download or is over 20 MB. */
  private async getBytes(url: string): Promise<Uint8Array | null> {
    if (isDesktop) {
      const b = await call<ArrayBuffer>('fetch_bytes', { url }).catch(() => null);
      return b && b.byteLength ? new Uint8Array(b) : null;
    }
    try {
      const r = await fetch(url, { credentials: 'omit' });
      if (!r.ok || Number(r.headers.get('content-length')) > MAX_PDF_BYTES) return null;
      const b = await r.arrayBuffer();
      return b.byteLength && b.byteLength <= MAX_PDF_BYTES ? new Uint8Array(b) : null;
    } catch {
      return null;
    }
  }

  private texts = new Map<string, Promise<string | null>>();
  /** robots.txt and sitemap files are read by more than one check: download each once. */
  private getTextOnce(url: string): Promise<string | null> {
    let p = this.texts.get(url);
    if (!p) this.texts.set(url, (p = this.getText(url)));
    return p;
  }

  /**
   * Adds the pages listed in the site's sitemap files to the scan. Following links only
   * finds pages something links to; the sitemap also lists the ones nothing links to.
   */
  private async addSitemapPages(): Promise<void> {
    if (this.sitemapsRead) return;
    this.sitemapsRead = true;
    if (this.settings.sitemap === false || (this.scope !== 'site' && this.scope !== 'folder')) return;
    const robots = await this.getTextOnce(this.origin + '/robots.txt');
    const files = [...(robots ?? '').matchAll(/^[ \t]*sitemap[ \t]*:[ \t]*(\S+)/gim)].map((m) => m[1]);
    if (!files.length) files.push(this.origin + '/sitemap.xml');
    const read = new Set<string>();
    while (files.length && read.size < MAX_SITEMAPS && !this.stopped) {
      let file: URL;
      try {
        file = new URL(files.shift()!, this.origin);
      } catch {
        continue;
      }
      // Only this site's own sitemap files.
      if (read.has(file.href) || !this.siteOf(file)) continue;
      read.add(file.href);
      const xml = await this.getTextOnce(file.href);
      if (!xml || !/<(urlset|sitemapindex)[\s>]/i.test(xml)) continue;
      const locs = [...xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)].map((m) => decodeXml(m[1]));
      if (/<sitemapindex[\s>]/i.test(xml)) {
        files.push(...locs);
        continue;
      }
      const limit = this.settings.maxPages;
      for (const loc of locs) {
        if (limit > 0 ? this.later.length >= limit : this.seen.size >= pageLimit(this.settings)) return;
        let u: URL;
        try {
          u = new URL(normalizeUrl(loc));
        } catch {
          continue;
        }
        if (!this.inScope(u, 0)) continue;
        const key = this.canon(u);
        if (this.seen.has(key)) continue;
        // With a page limit, pages reached by following links go first (the ones visitors find);
        // sitemap pages wait and fill what is left of the limit.
        if (limit > 0) {
          this.later.push(key);
          continue;
        }
        this.seen.add(key);
        this.queue.push({ url: key, depth: 1 });
      }
    }
  }

  /** robots.txt, llms.txt and sitemap: can AI search and agents find and read the site? */
  private async siteChecks(): Promise<Issue[]> {
    const out: Issue[] = [];
    const robots = await this.getTextOnce(this.origin + '/robots.txt');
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
      const sm = await this.getTextOnce(this.origin + '/sitemap.xml');
      if (!sm || !/<(urlset|sitemapindex)/i.test(sm)) out.push(ruleIssue('ai-no-sitemap', [{ selector: '/sitemap.xml', html: '', note: 'No /sitemap.xml and no Sitemap: line in robots.txt' }]));
    }
    return out;
  }

  /** PDF files the pages link to, with where each is linked from. Not saved in the resume point: a resumed scan only checks PDFs found after the restart. */
  private pdfs = new Map<string, { refs: { page: string; selector: string; html: string }[]; facts?: PdfFacts | null }>();
  private pdfQueue: string[] = [];
  private pdfsOver = false;

  /** Notes each PDF a page links to (once per PDF) so it can be downloaded and checked. */
  private collectPdfs(page: string, links: LinkInfo[]) {
    if (this.settings.pdfs === false || !this.settings.categories.includes('accessibility')) return;
    for (const l of links) {
      if (l.type !== 'a') continue;
      const key = normalizeUrl(l.href);
      let u: URL;
      try { u = new URL(key); } catch { continue; }
      if (!/^https?:$/.test(u.protocol) || !/\.pdf$/i.test(u.pathname)) continue;
      let e = this.pdfs.get(key);
      if (!e) {
        if (this.pdfs.size >= MAX_PDFS) {
          this.pdfsOver = true;
          continue;
        }
        this.pdfs.set(key, (e = { refs: [] }));
        this.pdfQueue.push(key);
      }
      if (e.refs.length < MAX_PDF_REFS) e.refs.push({ page, selector: l.selector, html: l.html.slice(0, 160) });
    }
  }

  private async pdfWorker() {
    while (!this.stopped) {
      await this.gate();
      const url = this.pdfQueue.shift();
      if (!url) {
        if (this.pagesFinished) return;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      const bytes = await this.getBytes(url);
      this.pdfs.get(url)!.facts = bytes ? await inspectPdf(bytes).catch(() => null) : null;
    }
  }

  /** Puts each readable PDF's own problems on the pages that link to it, and drops the generic "check the PDF" note for it. */
  private applyPdfs(byUrl: Map<string, PageResult>) {
    for (const [url, e] of this.pdfs) {
      if (!e.facts || e.facts.encrypted) continue; // unread or locked files keep the review note
      const problems = pdfProblems(e.facts);
      for (const ref of e.refs) {
        const pg = byUrl.get(ref.page);
        if (!pg) continue;
        for (const p of problems) {
          const node = { selector: ref.selector, html: ref.html, note: url + ': ' + p.note };
          const have = pg.issues.find((i) => i.rule === p.rule);
          if (have) have.nodes.push(node);
          else pg.issues.push(ruleIssue(p.rule, [node]));
        }
        const link = pg.issues.find((i) => i.rule === 'a11y-pdf-link');
        if (link) {
          link.nodes = link.nodes.filter((n) => normalizeUrl(n.note ?? '') !== url);
          if (!link.nodes.length) pg.issues = pg.issues.filter((i) => i !== link);
        }
      }
    }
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
      // A frame that shows another page of this site is a page too: nothing else looks inside it.
      if ((l.type === 'a' || l.type === 'iframe') && this.inScope(parsed, depth)) {
        const page = this.canon(parsed);
        if (!this.seen.has(page) && this.seen.size < pageLimit(this.settings)) {
          this.seen.add(page);
          this.queue.push({ url: page, depth: depth + 1 });
        }
        if (this.seen.has(page)) {
          this.remember(page, pageUrl, l);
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
  private phonePlan = new PhonePlan();

  async run(): Promise<Report> {
    this.runStarted = Date.now();
    this.lastCheckpoint = Date.now();
    this.phase = 'pages';
    await loadEngineSource().catch(() => {});
    if (isDesktop) await call('set_speed', { perSecond: this.speed }).catch(() => {});
    // The site-wide checks and the sitemap wait for the first page, because the first page
    // can move the whole scan to another address (example.com -> www.example.com).
    let siteIssues: Promise<Issue[]> | null = null;
    let firstDone = this.report.pages.length > 0;
    const startSiteWork = async () => {
      siteIssues ??= this.settings.categories.includes('ai') ? this.siteChecks().catch(() => [] as Issue[]) : Promise.resolve([] as Issue[]);
      if (this.sitemapsRead) return;
      this.status = 'Reading the sitemap...';
      this.emit();
      await this.addSitemapPages().catch(() => {});
    };
    // Download a few pages ahead, but never more at once than the speed limit allows for.
    const prefetch = this.speed >= 3 ? 4 : 2;
    if (isDesktop) void call('keep_awake', { on: true }).catch(() => {});
    const linkWorkers = [this.linkWorker(), this.linkWorker(), this.pdfWorker()];
    const inflight = new Map<string, Promise<{ item: { url: string; depth: number }; res: FetchResult }>>();
    let ticks = 0;
    const tick = setInterval(() => {
      if (isDesktop && ++ticks % 5 === 0)
        void call<[number, number]>('speed_status').then(([now, chosen]) => { this.slowed = now > chosen * 1.5; }, () => {});
      this.emit();
    }, 1000);
    try {
      if (firstDone) await startSiteWork();
      while (!this.stopped && (this.queue.length || inflight.size || this.later.length)) {
        await this.gate();
        // No linked page is waiting: take the next page that only the sitemap lists.
        while (!this.queue.length && this.later.length && this.seen.size < pageLimit(this.settings)) {
          const url = this.later.shift()!;
          if (this.seen.has(url)) continue;
          this.seen.add(url);
          this.queue.push({ url, depth: 1 });
        }
        // The first page goes alone: where it ends up decides which site this is.
        const ahead = firstDone ? prefetch : 1;
        while (inflight.size < ahead && this.queue.length && this.report.pages.length + inflight.size < pageLimit(this.settings)) {
          const item = this.queue.shift()!;
          if (this.done.has(item.url)) continue; // reached earlier through another address
          inflight.set(item.url, this.fetchPage(item.url).then((res) => ({ item, res })));
        }
        if (!inflight.size) break;
        const { item, res } = await Promise.race(inflight.values());
        inflight.delete(item.url);
        await this.gate();
        if (this.stopped) break;
        this.report.linkStatus![item.url] = res.status ? { status: res.status } : { status: 0, note: res.error ?? 'could not connect' };
        const first = !firstDone;
        firstDone = true;
        if (!res.html || res.status >= 400) {
          this.linksDone++;
          if (this.report.pages.length === 0 && !this.queue.length && !inflight.size) {
            if (!isDesktop && res.error === 'blocked') throw new BlockedError(item.url);
            this.report.pages.push({
              url: item.url, title: '', scannedAt: new Date().toISOString(), status: res.status,
              error: res.status >= 400 ? `The server answered HTTP ${res.status}.`
                : res.status && !res.error ? `This address did not send a web page${res.contentType ? ` (it sent ${res.contentType.split(';')[0].trim()})` : ''}.`
                : `Could not load: ${res.error ?? 'no answer'}`,
              issues: [], links: [], stats: { elements: 0, images: 0, links: 0, forms: 0 },
            });
          }
          continue;
        }
        const final = new URL(normalizeUrl(res.finalUrl || item.url));
        // The address typed in sends visitors somewhere else (example.com -> www.example.com,
        // http -> https, an old name -> the new one). That is the site to check.
        if (first && final.origin !== this.origin) this.moveTo(final);
        // "This folder only" means the folder the start page really lives in (/shop -> /shop/).
        else if (first) this.folder = final.pathname.replace(/[^/]*$/, '');
        if (first) await startSiteWork();
        if (!this.siteOf(final)) {
          this.leftSite.push(item.url); // a page of the site that redirects to another website
          continue;
        }
        const finalUrl = this.canon(final);
        if (this.done.has(finalUrl)) continue; // two addresses, one page: already checked
        this.done.add(finalUrl);
        this.current = finalUrl;
        this.status = 'Checking ' + finalUrl;
        this.emit();
        const host = this.host();
        if (!host) throw new Error('The scan window closed.');
        // Desktop: fetch the page's style sheets once each (they count toward the speed limit)
        // and put them in the page, so the checker can read every style rule.
        if (isDesktop) await this.loadCss(res.html, finalUrl);
        const page = await scanHtml(res.html, finalUrl, this.settings, host, isDesktop ? (href) => this.css.get(href) ?? null : undefined, await this.newSheets(res.html, finalUrl), (this.kb ??= new KeyboardPlan(this.settings, this.report.pages)), this.phonePlan);
        page.status = res.status;
        page.stats.bytes = res.bytes;
        if (res.cookies?.length && this.settings.categories.includes('privacy')) page.issues.push(...cookieIssues(res.cookies, finalUrl, this.cookiesSeen));
        this.interner.intern(page);
        this.handleLinks(finalUrl, item.depth, page.links);
        this.collectPdfs(finalUrl, page.links);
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
    // A report must never look clean because nothing was checked: say why there are no pages.
    if (!this.report.pages.length) {
      const st = this.report.linkStatus![this.start];
      this.report.pages.push({
        url: this.start, title: '', scannedAt: new Date().toISOString(), status: st?.status,
        error: this.stopped ? 'The scan was stopped before the first page was checked.'
          : st && st.status >= 400 ? `The server answered HTTP ${st.status}.`
          : st && st.status === 0 ? `Could not load: ${st.note ?? 'no answer'}`
          : 'No page could be checked at this address.',
        issues: [], links: [], stats: { elements: 0, images: 0, links: 0, forms: 0 },
      });
    }
    if (this.leftSite.length)
      this.report.notes!.push(`${this.leftSite.length} address${this.leftSite.length === 1 ? '' : 'es'} on the site send${this.leftSite.length === 1 ? 's' : ''} visitors to another website, so ${this.leftSite.length === 1 ? 'it was' : 'they were'} not checked: ${this.leftSite.slice(0, 3).join(', ')}${this.leftSite.length > 3 ? ' ...' : ''}`);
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
    const extra: Issue[] = siteIssues ? await (siteIssues as Promise<Issue[]>) : [];
    const firstOk = this.report.pages.find((p) => !p.error);
    if (extra.length && firstOk) firstOk.issues.push(...extra);
    this.applyPdfs(byUrl);
    if (this.pdfsOver) this.report.notes!.push(`The site links to more than ${MAX_PDFS} PDF files. The first ${MAX_PDFS} were opened and checked; the others still need a check by hand.`);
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
      sitemapsRead: this.sitemapsRead,
      later: this.later,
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
