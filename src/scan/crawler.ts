// Whole-site scan built for long runs (hours, thousands of pages).
// - Rust downloads pages and checks links (several at once, no browser limits).
// - Each page is checked in a locked-down frame by the same checker as before.
// - Pause / resume; a resume point is saved to disk every few minutes so a
//   crash, restart or power cut does not lose the work.
// - Memory and report size stay small: repeated problem elements are shared,
//   and link lists are only kept for links that turned out broken.

import type { IssueNode, LinkInfo, PageResult, Report, ScanSettings, Severity } from '../shared/types';
import { pageLimit } from '../shared/types';
import type { Issue } from '../shared/types';
import { finalizeReport, makeReport, nodeKey, noteDownloadTime, ruleIssue, SLOW_PAGE_MS } from '../shared/report';
import { PageClock, SteadyEta, timeLeft } from './eta';
import { cookieIssues } from './cookies';
import { NodeInterner, packReport, unpackReport, type PackedReport } from '../shared/pack';
import { call, isDesktop, type FetchResult, type LinkStatusRow, type SavedSignIn } from '../desktop';
import { BlockedError, loadEngineSource, KeyboardPlan, PhonePlan, ScriptsPlan, scanHtml } from './runner';
import type { Sheet } from './source';
import { inspectPdf, pdfProblems, type PdfFacts } from './pdf';
import { frameMark, PLATFORM_FILES } from '../shared/vendor';
import { RULES } from '../engine/rules';
import { SEVERITY_INFO } from '../shared/types';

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
  /** The site ended the sign-in: the scan waits for the person to sign in again. */
  needsSignIn?: boolean;
  current?: string;
  paused: boolean;
  phase: 'starting' | 'pages' | 'links' | 'saving' | 'done';
  /** Problems found so far: distinct elements by priority, and kinds of "needs manual review". */
  found?: FoundSoFar;
  /** The last few pages checked, newest first. */
  recent?: RecentPage[];
  /** Pages checked at each screen size, and the problems only that size showed. */
  sizes?: SizeTally;
  /** False when "Check other screen sizes too" is off: only the wide screen is checked. */
  sizesOn?: boolean;
  /** True when the other screen sizes get the full checks on every page, not a few pages per layout. */
  sizesEvery?: boolean;
  /** The site asks the visitor to prove they are a person: the scan waits for someone to do it. */
  needsPerson?: boolean;
  personUrl?: string;
  /** The site refused several pages in a row: the scan waits for the person to choose. */
  keepsRefusing?: boolean;
  /** One of the refused pages, to open in a window so a person can see what the site says. */
  refusedUrl?: string;
  /** A part of the site at another address (shop.example.com) refused the scan, or wants proof
   *  of a person. Its pages are set aside and the scan carries on; the person is told. */
  subAsk?: { host: string; pages: number; check: boolean; url: string };
  /** The settings this scan runs with, for the progress screen. */
  speed?: number;
  keyboard?: ScanSettings['keyboard'];
  level?: string;
}

export type FoundSoFar = Record<Severity | 'review', number>;
export type SizeTally = Record<'desktop' | 'laptop' | 'tablet' | 'phone', { pages: number; problems: number }>;
const emptySizes = (): SizeTally => ({ desktop: { pages: 0, problems: 0 }, laptop: { pages: 0, problems: 0 }, tablet: { pages: 0, problems: 0 }, phone: { pages: 0, problems: 0 } });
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
  /** The site this scan was signed in to (never the sign-in itself). */
  signedInTo?: string;
  /** Addresses a signed-in scan must not open. */
  skipped?: string[];
  /** Sub-sites the person chose to leave out after they refused the scan. */
  subAnswer?: Record<string, 'no'>;
}

const NON_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|avif|ico|bmp|tiff?|zip|rar|7z|gz|tgz|mp4|m4v|mp3|wav|webm|mov|avi|docx?|xlsx?|pptx?|csv|txt|xml|json|js|mjs|css|woff2?|ttf|otf|eot|exe|msi|dmg|apk|rss|atom)$/i;
const NOISE_PARAMS = /^(utm_[a-z]+|fbclid|gclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_ga|_gl|ref|ref_|_pos|_sid|_ss|_psq|_v|variant|srsltid|igshid)$/i;
const LINK_BATCH = 24;
const CHECKPOINT_EVERY_MS = 90_000;
/** Answers that mean "the site will not show this page to the scan", not "the page is missing". */
const REFUSED = new Set([401, 403, 429, 503, 999]);
/** After this many refused pages in a row the scan stops asking (and waits, if someone is there). */
const REFUSED_IN_A_ROW = 5;
/** Told to carry on without asking: after this many refused pages in a row the scan stops asking for pages. */
const REFUSED_GIVE_UP = 30;
/** How long the scan waits for "scan that other address too?" once it has nothing else to do. */
const SUB_ANSWER_WAIT_MS = Number((globalThis as { __SUB_WAIT_MS?: number }).__SUB_WAIT_MS) || 120_000;

/** The file a picture address points at, without the part after "?" (the size asked for). '' = not a picture file. */
function imageFile(u: URL): string {
  return /\.(jpe?g|png|gif|webp|avif|svg|bmp|ico)$/i.test(u.pathname) ? u.origin + u.pathname : '';
}
/** Most sitemap files read in one scan (a sitemap can point at more sitemaps). */
const MAX_SITEMAPS = 50;
const MAX_PDFS = 100;
/** Once this many style files are checked, files from other websites are no longer added. */
const MAX_SHEETS = 300;
/** Most different tools of other companies (frames) opened and checked in one scan. */
const MAX_FRAMES = 30;
/**
 * Rules about a whole page, which a tool inside a frame is not: a page title, one main
 * area, a first heading, a way to skip the menu, room to zoom.
 */
const NOT_FOR_FRAMES = new Set([
  'document-title', 'bypass', 'landmark-one-main', 'page-has-heading-one', 'region', 'meta-viewport', 'meta-viewport-large',
  'a11y-reflow', 'a11y-text-spacing', 'a11y-meta-refresh', 'a11y-pdf-link', 'a11y-embedded-media', 'a11y-frame-not-checked', 'kb-skip-broken',
  // Colours: a see-through tool takes its background from the page it sits in, which the check cannot see.
  'color-contrast', 'color-contrast-enhanced', 'a11y-icon-contrast', 'a11y-link-colour-only',
]);
/** A tool that does not answer in this time is left alone, and so are the other tools of that company. */
const FRAME_TIMEOUT_MS = 30_000;
/** A tool on this computer or the local network is only opened when the scanned site is there too. */
const LOCAL_HOST = /^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[)|\.local$/i;
/** A tool with scripts of its own (not counting data blocks) builds or changes itself when it runs. */
const HAS_SCRIPT = /<script\b(?![^>]*\btype=["']?(?:application\/(?:ld\+)?json|text\/(?:template|plain|x-[a-z-]+))["']?)[^>]*>/i;

/** What became of one tool: checked (with what was found), or why not. */
type FrameResult = { found: Issue[] } | { why: 'scripts' | 'unreachable' | 'elsewhere' };
/** Rules of thumb for the hidden window a script-built tool is checked in, when the frame gives no size. */
const TOOL_WINDOW = { width: 480, height: 720 };
/** Most places kept for one rule, and in all, from one tool checked in a window of its own. */
const TOOL_MAX_PER_RULE = 25;
const TOOL_MAX_PLACES = 150;

/** The size a frame's tag asks for ('width="420"'), not a percentage and not part of another word or the address. */
function frameSize(tag: string, name: 'width' | 'height', fallback: number): number {
  const plain = tag.replace(/\b(?:src|srcdoc|data-[\w-]+)\s*=\s*(?:"[^"]*"|'[^']*'|\S+)/gi, '');
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']?(\\d{2,4})(?=["'\\s>]|$)`, 'i').exec(plain) ?? new RegExp(`style\\s*=\\s*["'][^"']*?(?:^|[;\\s"'])${name}\\s*:\\s*(\\d{2,4})px`, 'i').exec(plain);
  return Number(m?.[1]) || fallback;
}

/**
 * What a tool said about itself, made safe to use. The tool's scripts ran next to the
 * checker, so the answer is a claim, not a fact. Only where each finding is (selector,
 * HTML, note) is taken from it, cut to size. What the finding is called, why it matters,
 * how to fix it and which standard it breaks come from the app's own tables, and only for
 * rules the app knows. So a tool can at worst be wrong about itself; it cannot put its own
 * words into the report, the fix plan or the email.
 */
async function trustedFindings(claimed: unknown): Promise<Issue[]> {
  if (!Array.isArray(claimed)) return [];
  const { axeCatalogue } = await import('../engine/axeMeta');
  const axeRules = axeCatalogue();
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const out: Issue[] = [];
  const taken = new Set<string>();
  let places = 0;
  for (const raw of claimed.slice(0, 200)) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    const rule = text(c.rule, 80);
    if (!rule || taken.has(rule) || !Array.isArray(c.nodes) || c.kind !== 'violation') continue;
    const nodes: IssueNode[] = [];
    for (const n of c.nodes.slice(0, TOOL_MAX_PER_RULE)) {
      if (!n || typeof n !== 'object' || places >= TOOL_MAX_PLACES) continue;
      const m = n as Record<string, unknown>;
      const selector = text(m.selector, 300);
      if (!selector) continue;
      const note = text(m.note, 300);
      nodes.push(note ? { selector, html: text(m.html, 300), note } : { selector, html: text(m.html, 300) });
      places++;
    }
    if (!nodes.length) continue;
    const own = RULES[rule];
    const axe = axeRules.get(rule);
    if (own) {
      if (own.category !== 'accessibility' || own.kind === 'review') continue;
      out.push(ruleIssue(rule, nodes));
    } else if (axe) {
      const severity = typeof c.severity === 'string' && c.severity in SEVERITY_INFO ? (c.severity as Severity) : 'moderate';
      out.push({ ...axe, severity, kind: 'violation', nodes });
    } else continue;
    taken.add(rule);
  }
  return out;
}
const MAX_PDF_REFS = 200;
const MAX_PDF_BYTES = 20 * 1024 * 1024;
const IP_HOST = /^(\d{1,3}(\.\d{1,3}){3}|\[.*\])$/;

/** A site's name without "www.": example.com and www.example.com are the same site. */
function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

const decodeXml = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");

// ---------- scanning while signed in ----------

/** With a sign-in, the scan asks the site "am I still signed in?" every this many answers... */
const PROOF_EVERY = 20;
/** ...and after this many when an answer looked like a signed-out visitor's. */
const SUSPECT_AFTER = 3;
const MAX_SKIPPED = 2000;
/** After a new sign-in, at most this many addresses are opened one at a time. */
const CAREFUL_MAX = 25;

/** Signing out. These words mean it wherever they stand in a name: "logout.action", "doLogout", "user-sign-out". */
const SIGN_OUT = /(?:^|-|do|user|auth)(?:log-?out|sign-?out|log-?off|sign-?off|abmelden|ausloggen|deconnexion|deconnecter|cerrar-?sesion|desconectar|uitloggen|afmelden|logga-?ut|log-?ud|wyloguj)/;
/** Words that always mean "this does something", as a whole word of a name: "delete", "account-delete-7". */
const STRONG_PART = /(?:^|-)(?:delete|destroy|erase|purge|unsubscribe|deactivate|revoke|disconnect|unlink|impersonate|terminate)(?:-|$)/;
/**
 * Everyday words. They mean an action when they are the whole name ("cancel", "clear"), or
 * stand with the thing they act on ("cancel-order", "empty-cart", "remove-12"). They do not
 * in "clear-glass-vase" or "how-to-cancel-an-order": those are ordinary pages.
 */
const EVERYDAY = 'remove|trash|cancel|clear|empty|approve|reject|publish|unpublish|duplicate|reorder|disable|del|kill|exit';
const THINGS = 'all|order|orders|account|item|items|cart|basket|bag|subscription|membership|address|card|booking|reservation|user|session|sessions|post|comment|file|message|payment|plan|\\d+';
const EVERYDAY_PART = new RegExp(`^(?:(?:${EVERYDAY})(?:-(?:${THINGS}))?|(?:${THINGS})-(?:${EVERYDAY}))$`);
/** A one-time security code in an address means the address does something. */
const TOKEN_KEY = /^(?:_?wpnonce|_?nonce|_?csrf(?:[-_]?token)?|csrfmiddlewaretoken|authenticity_token|__requestverificationtoken|form[-_]?key|_?token|sesskey|_?xsrf(?:[-_]?token)?)$/i;
/** "?action=delete", "?do=cancel": the name of the question says its answer is an action. */
const ACTION_KEY = /^(?:action|do|cmd|op|task|act|mode|_?method)$/i;
/** Link names. Signing out counts wherever it stands ("Not you? Sign out"); the others at the start. */
const SIGN_OUT_TEXT = /\b(?:log ?out|sign ?out|log ?off|sign ?off|abmelden|ausloggen|d[eé]connexion|cerrar sesi[oó]n|uitloggen|afmelden|logga ut)\b/i;
const ACTION_TEXT = /^(?:delete|remove|cancel|unsubscribe|deactivate|trash|empty (?:cart|basket|bag|trash)|clear (?:cart|basket|bag|all))\b/i;

/** A part of an address, made plain: "doLogout.action" -> "do-logout". */
function plainPart(s: string): string {
  let t = s;
  try { t = decodeURIComponent(s); } catch { /* keep as written */ }
  return t.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/[_\s]+/g, '-').replace(/\.[a-z0-9]{1,6}$/, '');
}

/**
 * Does opening this address look like it DOES something (signs out, deletes, cancels)?
 * A signed-in scan never opens such an address: for a signed-in visitor, a link can be a button.
 * `text` is what the links to it are called. It cannot know every site's addresses, so the
 * app also tells people to use a plain visitor account.
 */
export function actionLike(u: URL, text = ''): boolean {
  const parts = u.pathname.split('/').map(plainPart);
  if (parts.some((p, i) => SIGN_OUT.test(p) || STRONG_PART.test(p) || EVERYDAY_PART.test(p) || (/^(?:end|close)$/.test(p) && /^sessions?$/.test(parts[i - 1] ?? '')))) return true;
  for (const [k, v] of u.searchParams) {
    if (TOKEN_KEY.test(k)) return true;
    const key = plainPart(k);
    const value = plainPart(v);
    if (SIGN_OUT.test(key) || SIGN_OUT.test(value) || STRONG_PART.test(key) || EVERYDAY_PART.test(key)) return true;
    if (ACTION_KEY.test(k) && (STRONG_PART.test(value) || EVERYDAY_PART.test(value))) return true;
  }
  // A page can link to one address under several names: each is looked at.
  return text.split(' | ').some((t) => {
    const name = t.trim().replace(/\s+/g, ' ').slice(0, 80);
    return SIGN_OUT_TEXT.test(name) || ACTION_TEXT.test(name);
  });
}

/**
 * A hand-over step of signing in: an OAuth / OpenID "authorize" address or a single sign-on
 * address, with the values such a step carries after the "?". Visitors never stay on it.
 */
export function signInStep(u: URL): boolean {
  if (!/\/(?:oauth2?|openid-connect|openid|saml2?|sso)(?:\/|$)|\/authorize\/?$/i.test(u.pathname)) return false;
  const keys = [...u.searchParams.keys()].map((k) => k.toLowerCase());
  return ['client_id', 'redirect_uri', 'response_type', 'samlrequest', 'state', 'nonce', 'code_challenge'].filter((k) => keys.includes(k)).length >= 2;
}

/** The same site, a sub-site of it, or the site it is a sub-site of (names without "www."). */
function relatedHosts(a: string, b: string): boolean {
  return a === b || a.endsWith('.' + b) || b.endsWith('.' + a);
}

/** Two addresses of the same page: same site, same path, same part after "?". */
function samePage(a: string, b: string): boolean {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return bareHost(x.hostname) === bareHost(y.hostname) && x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, '') && x.search === y.search;
  } catch {
    return false;
  }
}

/**
 * Did this answer end on the sign-in page (`gate`: where a stranger who asks for the
 * members' page `page` is sent)? Sites add "come back to" notes after the "?", so only the
 * path counts. A site that keeps all its pages on one path ("index.php?route=...") is told
 * apart by the "?" values in which the sign-in page differs from the members' page.
 */
function onGate(final: string, gate: string, page: string): boolean {
  try {
    const f = new URL(final);
    const g = new URL(gate);
    const p = new URL(page);
    const path = (u: URL) => u.pathname.replace(/\/+$/, '');
    if (bareHost(f.hostname) !== bareHost(g.hostname) || path(f) !== path(g)) return false;
    if (path(g) !== path(p) || bareHost(g.hostname) !== bareHost(p.hostname)) return true;
    const telling = [...g.searchParams.keys()].filter((k) => g.searchParams.get(k) !== p.searchParams.get(k));
    return telling.length > 0 && telling.every((k) => f.searchParams.get(k) === g.searchParams.get(k));
  } catch {
    return false;
  }
}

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
    const asked = performance.now();
    const r = await fetch(url, { redirect: 'follow', credentials: 'omit' });
    const type = r.headers.get('content-type') || '';
    const html = /html/i.test(type) || !type ? await r.text() : null;
    return { status: r.status, finalUrl: r.url || url, contentType: type, html, bytes: html?.length ?? 0, ms: performance.now() - asked };
  } catch {
    return { status: 0, finalUrl: url, contentType: '', html: null, bytes: 0, error: 'blocked' };
  }
}

export class Crawler {
  private report: Report;
  private queue: { url: string; depth: number }[] = [];
  private seen = new Set<string>();
  private linkQueue: string[] = [];
  /** Picture files waiting for a link check; checked after the pages (see takeImageQueue). */
  private imageQueue: string[] = [];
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
  /** The sitemap being read in the background. */
  private sitemapJob: Promise<void> | null = null;
  /** How often each page got "too many requests" (it is asked for again, up to 3 times). */
  private busyTries = new Map<string, number>();
  /** The site the browser engine downloads pages of (desktop app), once it was asked to. */
  private browserSite: string | null | undefined;

  /** Has the app's browser engine download this site's pages, unless it already does. */
  private async useBrowser() {
    if (!isDesktop || this.settings.signIn || this.browserSite === this.origin) return;
    // Asked once per site: at the start, and again if the first page moved the scan
    // to another address than the window ended up at.
    if (this.browserSite !== undefined && this.browserAsked === this.origin) return;
    this.browserAsked = this.origin;
    this.browserSite = await call<string | null>('browser_site', { origin: this.origin }).catch(() => null);
  }
  private browserAsked = '';
  /** Pages only the sitemap lists, used after the linked pages when there is a page limit. */
  private later: string[] = [];
  /** The saved sign-in this scan is using right now (desktop app). */
  private signIn: SavedSignIn | null = null;
  /** The site that sign-in was for, kept for the report after the sign-in is gone. */
  private signedInTo = '';
  /** Answers from the site since the scan last asked "am I still signed in?". */
  private sinceProof = 0;
  /** An answer since then looked like what a signed-out visitor gets. */
  private suspect = false;
  /** Addresses that gave no page to check since the scan last knew it was signed in. */
  private dropped: { url: string; depth: number }[] = [];
  private signOuts = 0;
  private firstSignOutAt = 0;
  /** After a new sign-in: this many addresses are opened one at a time, with a check after each. */
  private careful = 0;
  private lastAsked: { url: string; depth: number } | null = null;
  /** Addresses that signed the scan out when it opened them. */
  private signOutLinks: string[] = [];
  /** Pages being downloaded right now. */
  private inflight = new Map<string, { item: { url: string; depth: number }; got: Promise<{ item: { url: string; depth: number }; res: FetchResult }> }>();
  /** Waiting for the person to sign in again. */
  private needsSignIn = false;
  private needsPerson = false;
  /** The page that asked for the check, opened in the window the person passes it in. */
  private personUrl = '';
  private checkTries = new Map<string, number>();
  /** Pages the site would only show once a person proved they are one, and nobody did. */
  private blockedByCheck: string[] = [];
  private refusedInARow = 0;
  private refusedLately: { url: string; depth: number }[] = [];
  /** Pages the site answered with "no" (401, 403, 429 and 503 after waiting). */
  private refusedPages = new Set<string>();
  /** The site refused page after page: the scan waits for the person to press Resume. */
  private keepsRefusing = false;
  private checkGaveUp = 0;
  /** Pages asked for a second time after Resume. Refused again, they stay refused and the scan moves on. */
  private askedAgain = new Set<string>();
  /** The pages Resume will ask for again (the ones that made the scan stop and ask). */
  private refusedNow: string[] = [];
  /** The person chose "carry on without these pages": the scan no longer stops to ask. */
  private carryOn = false;

  /** Leaves the refused pages out and carries on, without stopping to ask again. */
  skipRefused() {
    if (!this.keepsRefusing) return;
    this.carryOn = true;
    const skip = new Set(this.refusedNow);
    this.queue = this.queue.filter((x) => !skip.has(x.url));
    this.linksDone++;
    this.resume();
  }

  /** Waits for someone to pass the site's "are you a person?" check, then carries on. */
  private async waitForPerson(url: string) {
    if (!this.needsPerson) {
      this.personUrl = url;
      this.needsPerson = true;
      this.pause();
      // Nobody may come back for hours: the computer may sleep while it waits.
      void call('keep_awake', { on: false }).catch(() => {});
    }
    await this.gate();
    this.needsPerson = false;
    if (!this.stopped) void call('keep_awake', { on: true }).catch(() => {});
  }
  private sizes = emptySizes();
  /** Addresses not opened while signed in, because they look like they do something. */
  private skipped = new Set<string>();
  private resumed = false;

  /** A check for an AI agent: it must not touch the resume point of the owner's own scan. */
  noCheckpoint = false;

  constructor(
    private start: string,
    private scope: Scope,
    private settings: ScanSettings,
    private host: () => HTMLElement | null,
    private onStats: (s: CrawlStats) => void,
    resume?: CrawlCheckpoint,
    /** A scheduled scan: nobody is there to answer a question. */
    private unattended = false,
  ) {
    this.start = normalizeUrl(start);
    this.setSite(new URL(this.start));
    this.resumed = !!resume;
    if (resume) {
      this.report = unpackReport(resume.report);
      for (const p of this.report.pages) this.done.add(p.url);
      // Older resume points have no flag; their queue was built without the sitemap, so leave it be.
      this.sitemapsRead = resume.sitemapsRead ?? true;
      this.later = resume.later ?? [];
      this.signedInTo = resume.signedInTo ?? '';
      this.skipped = new Set(resume.skipped ?? []);
      this.subAnswer = new Map(Object.entries(resume.subAnswer ?? {}));
      for (const p of this.report.pages) this.interner.intern(p);
      this.queue = resume.queue;
      this.seen = new Set(resume.seen);
      const isPicture = (u: string) => { try { return !!imageFile(new URL(u)); } catch { return false; } };
      this.linkQueue = resume.linkQueue.filter((u) => !isPicture(u));
      this.imageQueue = resume.linkQueue.filter(isPicture);
      this.linkSeen = new Set(resume.linkSeen);
      for (const u of this.linkSeen) {
        let file = '';
        try { file = imageFile(new URL(u)); } catch { /* not an address */ }
        if (file && !this.imageFiles.has(file)) this.imageFiles.set(file, u);
      }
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
    const pagesFound = Math.min(this.seen.size - this.heldPages, pageLimit(this.settings));
    const linksFound = pagesFound + this.linkSeen.size;
    const linksDone = Math.min(this.linksDone, linksFound);
    const elapsedMs = this.activeMs();
    // Pages and links apart: pages left x recent time per page, links left x the gap between requests.
    // Addresses that turn out not to be pages (a redirect, a 404) count as found but never as
    // done, so what is left is read from the lines of work themselves.
    const pagesLeft = this.pagesFinished ? 0 : Math.min(Math.max(0, pageLimit(this.settings) - pagesDone), this.queue.length + this.later.length + 1);
    const linksLeft = this.linkQueue.length + this.imageQueue.length;
    const remainingMs = this.eta.next(timeLeft({ pagesLeft, msPerPage: this.pageClock.msPerPage, linksLeft, gapMs: this.gapMs ?? 1000 / this.speed }), elapsedMs);
    return {
      pagesDone,
      pagesFound,
      linksDone,
      linksFound,
      elapsedMs,
      remainingMs,
      status: this.status,
      current: this.current,
      paused: this.paused,
      phase: this.phase,
      slowed: this.slowed,
      needsSignIn: this.needsSignIn && this.paused,
      needsPerson: this.needsPerson && this.paused,
      personUrl: this.needsPerson ? this.personUrl : undefined,
      keepsRefusing: this.keepsRefusing && this.paused,
      refusedUrl: this.keepsRefusing ? this.refusedNow[0] : undefined,
      subAsk: this.subBlocked.size && !this.pagesFinished ? (([host, b]) => ({ host, pages: (this.subHeld.get(host)?.items.length ?? 0) + (this.subHeld.get(host)?.listed.length ?? 0), check: b.check, url: b.url }))([...this.subBlocked][0]) : undefined,
      sizes: this.settings.categories.includes('accessibility') ? { ...this.sizes } : undefined,
      sizesOn: this.settings.phone !== false,
      sizesEvery: this.settings.sizesEvery === true,
      found: { ...this.found },
      recent: this.recent.slice(),
      speed: this.settings.speed,
      keyboard: this.settings.keyboard ?? 'all',
      level: (this.settings.standard === 'wcag3' ? 'WCAG 3 draft, aiming for ' : 'WCAG 2.2 ') + (this.settings.wcagLevel || 'AA'),
    };
  }

  /** Time the scan has run, without pauses. */
  private activeMs(): number {
    return this.elapsedBefore + (this.runStarted && !this.paused ? Date.now() - this.runStarted : 0);
  }
  /** Recent time per page, and the time to go as shown (see eta.ts). */
  private pageClock = new PageClock();
  private eta = new SteadyEta();
  /** The gap between requests right now (desktop: from the downloader, which slows down when a site pushes back). */
  private gapMs: number | null = null;

  private notePage(page: PageResult) {
    if (!page.error) {
      this.sizes.desktop.pages++;
      for (const k of ['laptop', 'tablet', 'phone'] as const) {
        const n = page.stats.sizes?.[k];
        if (n === undefined) continue;
        this.sizes[k].pages++;
        this.sizes[k].problems += n;
      }
    }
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
    this.wake?.();
    // A tool of another company may be open in its hidden window: close it, do not wait for it.
    if (isDesktop) void call('tool_cancel').catch(() => {});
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
    if (this.settings.subdomains !== false && !IP_HOST.test(this.siteHost) && h.endsWith('.' + this.siteHost)) {
      // The person said "leave it out": it is another website from then on (its links are still checked).
      return this.subAnswer.get(u.host) === 'no' ? null : 'sub';
    }
    return null;
  }

  // ---------- a part of the site at another address ----------
  // shop.example.com is often run by another company, behind its own guard. The scan finds
  // out early: the first page it meets there is asked for next, not hours later. When that
  // address refuses the scan, or wants proof of a person, the scan does not stop: the pages
  // of that address are set aside, everything else carries on, and the person is told. They
  // can pass the check (the pages then come back, first in line) or leave that address out.
  private subAnswer = new Map<string, 'no'>();
  /** Sub-sites that refuse the scan right now, and why. */
  private subBlocked = new Map<string, { check: boolean; url: string }>();
  private subHeld = new Map<string, { items: { url: string; depth: number }[]; links: { pageUrl: string; depth: number; l: LinkInfo }[]; listed: string[] }>();
  /** Sub-sites the scan has met (their first page went to the front of the line). */
  private subMet = new Set<string>();
  /** Sub-sites that gave at least one page. */
  private subGood = new Set<string>();
  private subRefused = new Map<string, number>();

  private subHost(url: string): string {
    try {
      const u = new URL(url);
      return this.siteOf(u) === 'sub' ? u.host : '';
    } catch {
      return '';
    }
  }
  private heldFor(host: string) {
    let h = this.subHeld.get(host);
    if (!h) this.subHeld.set(host, (h = { items: [], links: [], listed: [] }));
    return h;
  }
  private get heldPages(): number {
    let n = 0;
    for (const h of this.subHeld.values()) n += h.items.length;
    return n;
  }

  /** True = this newly found page waits, because its address refuses the scan right now. */
  private holdSub(u: URL, key: string, from?: { pageUrl: string; depth: number; l: LinkInfo }): boolean {
    if (!this.subBlocked.has(u.host) || this.siteOf(u) !== 'sub') return false;
    const h = this.heldFor(u.host);
    if (from) { if (h.links.length < 20_000) h.links.push(from); }
    else if (h.listed.length < 20_000) h.listed.push(key);
    return true;
  }

  /** That address refused: its pages in the line are set aside, and the person is told. */
  private blockSub(host: string, check: boolean, item: { url: string; depth: number }, keep: boolean) {
    if (!this.subBlocked.has(host)) this.subBlocked.set(host, { check, url: item.url });
    const h = this.heldFor(host);
    if (keep) h.items.push(item);
    const mine = (x: { url: string }) => this.subHost(x.url) === host;
    h.items.push(...this.queue.filter(mine));
    this.queue = this.queue.filter((x) => !mine(x));
    h.listed.push(...this.later.filter((url) => mine({ url })));
    this.later = this.later.filter((url) => !mine({ url }));
    this.emit();
  }

  /** The person's answer: try that address again (its pages go first), or leave it out. */
  answerSub(host: string, again: boolean) {
    const h = this.subHeld.get(host) ?? { items: [], links: [], listed: [] };
    if (!this.subBlocked.has(host)) return;
    this.subBlocked.delete(host);
    this.subHeld.delete(host);
    this.subRefused.delete(host);
    if (!again) {
      this.subAnswer.set(host, 'no');
      this.subLeftOut.push({ host, pages: h.items.length + h.listed.length, why: 'left' });
      for (const it of h.items) this.seen.delete(it.url);
    }
    const before = this.queue.length;
    if (again) {
      for (const it of h.items) { this.checkTries.delete(it.url); this.queue.push(it); }
      const limit = pageLimit(this.settings);
      for (const key of h.listed) {
        if (this.seen.has(key)) continue;
        if (this.settings.maxPages > 0) { this.later.push(key); continue; }
        if (this.seen.size >= limit) break;
        this.seen.add(key);
        this.queue.push({ url: key, depth: 1 });
      }
    }
    // The links go through again: pages of the site once more, or links to another website now.
    for (const x of h.links) this.handleLinks(x.pageUrl, x.depth, [x.l]);
    // First in line: if that address still refuses, the person hears it now, while they are there.
    if (again) this.queue.unshift(...this.queue.splice(before));
    this.emit();
    this.wake?.();
  }
  /** Set while the page loop waits for an answer, so the answer can wake it. */
  private wake?: () => void;
  /** The pages ran out and a question is still open: waits up to two minutes for the answer. */
  private async waitSubAnswer(): Promise<boolean> {
    if (this.unattended || this.stopped || this.checkGaveUp || !this.subBlocked.size || this.report.pages.length >= pageLimit(this.settings)) return false;
    this.status = 'Waiting for your answer';
    this.emit();
    await new Promise<void>((r) => { this.wake = r; setTimeout(r, SUB_ANSWER_WAIT_MS); });
    this.wake = undefined;
    return !this.stopped && this.queue.length + this.later.length > 0;
  }
  /** Still refused at the end of the pages: those addresses are left out, and the report says so. */
  private closeSubQuestions() {
    for (const [host, why] of [...this.subBlocked]) {
      this.answerSub(host, false);
      const last = this.subLeftOut[this.subLeftOut.length - 1];
      if (last) last.why = why.check ? 'check' : 'refused';
    }
  }
  private subLeftOut: { host: string; pages: number; why: 'left' | 'check' | 'refused' }[] = [];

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
    // Every style sheet, so the page is checked as it really looks (a safety limit for odd sites).
    for (const href of hrefs.slice(0, 100)) {
      const text = await call<string | null>('fetch_text', { url: href }).catch(() => null);
      // Kept until a page of the site that links the file has had it checked. The oldest go first.
      if (text != null && !this.sheetsChecked.has(href)) {
        if (this.rawCss.size >= 200) this.rawCss.delete(this.rawCss.keys().next().value!);
        this.rawCss.set(href, text);
      }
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
      if (this.sheetsChecked.has(abs)) continue;
      // A style file from another website is another company's code. It is checked for
      // mistakes too, but reported apart, outside the score (the owner cannot fix it).
      // The owner's own files often sit on a sister address (a parent site, a sub-site, a
      // "static." name), whatever "Include sub-sites" says: those are not another company's.
      const at = new URL(abs);
      // Files the site's platform serves from the site's own address (its checkout, policy
      // and consent styles) are the platform's code too, not the owner's.
      const own = (!!this.siteOf(at) || relatedHosts(bareHost(at.hostname), this.siteHost)) && !PLATFORM_FILES.test(at.pathname);
      const other = !/^https?:$/.test(at.protocol) ? null : !own;
      if (other === null || (other && (!this.settings.categories.includes('standards') || this.sheetsChecked.size >= MAX_SHEETS))) {
        this.rawCss.delete(abs);
        continue;
      }
      // Desktop already downloaded it with the page's styles; the browser version fetches it here.
      const text = this.rawCss.get(abs) ?? (isDesktop ? null : await this.getText(abs));
      if (text == null) {
        // Another website may not let a browser read its file: do not ask again on every page.
        if (other && !isDesktop) this.sheetsChecked.add(abs);
        continue;
      }
      this.sheetsChecked.add(abs);
      this.rawCss.delete(abs);
      out.push(other ? { href: abs, text, other } : { href: abs, text });
    }
    return out;
  }

  // ---------- tools of other companies, in frames ----------

  /** What became of each tool, by its address. */
  private frames = new Map<string, Promise<FrameResult>>();
  /** Companies whose tool did not answer: their other tools are not tried. */
  private deadFrameHosts = new Set<string>();
  private framesOver = false;

  /**
   * A booking form, chat box or other tool from another company sits in a frame. Visitors
   * use it as part of this site, and the owner answers for it. A tool made of plain HTML is
   * opened by its own address and checked (each tool once); what is found goes on the page,
   * marked as that company's code, and counts like any other problem.
   *
   * A tool that builds itself with scripts is NOT judged: outside its own page it cannot
   * load its data, so the scan would see a state no visitor ever sees and blame the company
   * for it. Such a tool stays on the "check it by hand" list, and the note says why.
   */
  private async addFrameFindings(page: PageResult) {
    if (!this.settings.categories.includes('accessibility')) return;
    const listed = page.issues.find((i) => i.rule === 'a11y-frame-not-checked');
    if (!listed) return;
    for (const l of page.links) {
      if (l.type !== 'iframe') continue;
      // Only the frames the engine listed as real tools (shown, big enough, not a player).
      const node = listed.nodes.find((n) => n.selector === l.selector);
      if (!node) continue;
      await this.gate();
      if (this.stopped) return;
      let u: URL;
      try { u = new URL(l.href); } catch { continue; }
      const host = bareHost(u.hostname);
      // The owner's own sister sites are pages of the site, not another company's tool.
      if (this.siteOf(u) || relatedHosts(host, this.siteHost) || this.signIn?.hosts.some((h) => relatedHosts(host, h))) continue;
      if (this.unsafe(u.href)) continue;
      if (LOCAL_HOST.test(u.hostname) && !LOCAL_HOST.test(this.siteHost) && !this.siteHost.endsWith('.localhost')) continue;
      const key = normalizeUrl(u.href);
      let job = this.frames.get(key);
      if (!job) {
        if (this.frames.size >= MAX_FRAMES) {
          this.framesOver = true;
          continue;
        }
        this.frames.set(key, (job = this.checkFrame(u.href, host, l.html)));
      }
      const got = await job;
      const tail = ': test it with the keyboard and a screen reader';
      const start = (node.note ?? '').split(tail)[0];
      if ('why' in got) {
        const why = got.why === 'scripts' ? (isDesktop ? 'It builds itself with scripts, and the scan could not check it in a window of its own (it did not load there, or it needs the page around it).' : 'It builds itself with scripts, so the scan cannot check it from outside its own page (the desktop app can).') : got.why === 'elsewhere' ? 'Opened on its own, its address leads to another page, so the scan did not check it.' : 'The scan could not open it.';
        node.note = `${start}. ${why} Test it with the keyboard and a screen reader`;
        continue;
      }
      const places = got.found.reduce((n, f) => n + f.nodes.length, 0);
      node.note = `${start}. The scan opened it and found ${places === 0 ? 'no problems' : places === 1 ? '1 problem' : places + ' problems'}${places ? ' (listed with your other problems)' : ''}. A scan cannot find everything: test it with the keyboard and a screen reader too`;
      for (const f of got.found) {
        const nodes = f.nodes.map((n) => ({ ...n, selector: l.selector + ' >> ' + n.selector, note: frameMark(u.hostname.replace(/^www\./, '')) + (n.note ? ': ' + n.note : '') }));
        const have = page.issues.find((i) => i.rule === f.rule && i.kind === f.kind);
        if (have) have.nodes.push(...nodes);
        else page.issues.push({ ...f, nodes });
      }
    }
  }

  /** Opens one tool by its own address and checks it, if it is a tool that can be judged from outside. */
  private async checkFrame(url: string, host: string, tag = ''): Promise<FrameResult> {
    if (this.deadFrameHosts.has(host)) return { why: 'unreachable' };
    this.status = 'Checking a tool from ' + host;
    this.emit();
    const quiet = new Promise<null>((r) => setTimeout(() => r(null), FRAME_TIMEOUT_MS));
    const res = await Promise.race([this.fetchPage(url).catch(() => null), quiet]);
    const el = this.host();
    if (!res || !res.html || res.status >= 400 || !el) {
      this.deadFrameHosts.add(host);
      return { why: 'unreachable' };
    }
    const at = normalizeUrl(res.finalUrl || url);
    // The address sent the scan somewhere else: what is there is not this company's tool.
    try { if (bareHost(new URL(at).hostname) !== host) return { why: 'elsewhere' }; } catch { return { why: 'unreachable' }; }
    // Accessibility only, and nothing that is about a whole page or a whole site.
    const s: ScanSettings = { ...this.settings, categories: ['accessibility'], bestPractices: false, checkLinks: false, phone: false, pdfs: false, runScripts: false };
    let found: Issue[];
    if (HAS_SCRIPT.test(res.html)) {
      // A tool that builds itself with scripts only works at its own address. The locked-down
      // frame cannot give it that, so the desktop app opens it in a window of its own (off the
      // screen) and runs the same checker there.
      if (!isDesktop) return { why: 'scripts' };
      const raw = await call<string>('tool_check', {
        url,
        width: frameSize(tag, 'width', TOOL_WINDOW.width),
        height: frameSize(tag, 'height', TOOL_WINDOW.height),
        options: JSON.stringify({ settings: s, focusCheck: true, keyboard: s.keyboard !== 'off' }),
      }).catch(() => null);
      let got: { url?: unknown; page?: { issues?: unknown; error?: unknown } } | null = null;
      try { got = raw ? JSON.parse(raw) : null; } catch { got = null; }
      if (!got || typeof got !== 'object' || !got.page || typeof got.page !== 'object' || got.page.error) {
        // It did not load or did not answer: the company's other tools are not tried either.
        this.deadFrameHosts.add(host);
        return { why: 'scripts' };
      }
      // The tool took the window to another page (some do when they are not inside a page):
      // what is there is not the tool as visitors get it.
      try {
        const ended = new URL(typeof got.url === 'string' ? got.url : '');
        const asked = new URL(at);
        if (bareHost(ended.hostname) !== host || ended.pathname.replace(/\/+$/, '') !== asked.pathname.replace(/\/+$/, '')) return { why: 'elsewhere' };
      } catch { return { why: 'scripts' }; }
      found = await trustedFindings(got.page.issues);
    } else {
      if (isDesktop) await this.loadCss(res.html, at);
      const page = await scanHtml(res.html, at, s, el, isDesktop ? (href) => this.css.get(href) ?? null : undefined);
      if (page.error) return { why: 'unreachable' };
      found = page.issues;
    }
    return { found: found.filter((i) => i.kind === 'violation' && i.category === 'accessibility' && !NOT_FOR_FRAMES.has(i.rule) && !i.rule.startsWith('wcag3-')) };
  }

  /** A whole-site file (robots.txt, a sitemap). It never holds up the pages. */
  private async getText(url: string): Promise<string | null> {
    if (isDesktop) return call<string | null>('fetch_text', { url, spare: true }).catch(() => null);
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
    if (this.settings.sitemap === false || (this.scope !== 'site' && this.scope !== 'folder')) {
      this.sitemapsRead = true;
      return;
    }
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
        if (limit > 0 ? this.later.length >= limit : this.seen.size >= pageLimit(this.settings)) {
          this.sitemapsRead = true;
          return;
        }
        let u: URL;
        try {
          u = new URL(normalizeUrl(loc));
        } catch {
          continue;
        }
        if (!this.inScope(u, 0)) continue;
        const key = this.canon(u);
        if (this.seen.has(key)) continue;
        if (this.holdSub(u, key)) continue;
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
    // A scan stopped part-way reads the sitemap again when it is carried on (pages seen are skipped).
    if (!this.stopped) this.sitemapsRead = true;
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
      if (this.unsafe(key, l.text)) continue; // signed in: "Delete receipt.pdf" is not downloaded either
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
      if (this.unsafe(url)) continue;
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

  /**
   * Goes up each time the pages on their way are dropped (the site refused page after page,
   * asked for a person, or a new sign-in): a page still waiting for its turn is then not asked
   * for at all. Without this the waiting requests went out after the scan had said it stopped
   * asking, and were asked for again on Resume.
   */
  private fetchGen = 0;

  private async fetchPage(url: string): Promise<FetchResult> {
    if (isDesktop) return call<FetchResult>('fetch_page', { url }); // Rust keeps to the speed limit
    const gen = this.fetchGen;
    const wait = this.lastBrowserFetch + 1000 / this.speed - Date.now();
    this.lastBrowserFetch = Date.now() + Math.max(0, wait);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    // Paused while it waited: nothing goes out until the scan carries on.
    await this.gate();
    if (gen !== this.fetchGen || this.stopped) return { status: 0, finalUrl: url, contentType: '', html: null, bytes: 0, error: 'not asked' };
    return browserFetch(url);
  }

  // ---------- scanning while signed in ----------

  /**
   * Start of every desktop scan: the downloader drops the cookies of earlier scans.
   * With "Check pages behind a login" on, the sign-in saved for this site is put in.
   */
  private async startSignIn() {
    if (!isDesktop) return;
    const want = this.settings.signIn === true;
    const saved = await call<SavedSignIn | null>('signin_use', { url: want ? this.start : null }).catch(() => null);
    if (!want) return;
    const site = new URL(this.start).host;
    if (saved) this.useSignIn(saved);
    if (saved && (await this.signInWorks())) {
      this.signedInTo = site;
      return;
    }
    // No sign-in, or it has ended. A scan that is carried on after a restart was signed in before.
    const was = this.resumed && !!this.signedInTo;
    if (!this.unattended) {
      // With someone there, say so before an hour is spent on the wrong pages.
      if (saved && !this.resumed) {
        await this.dropSignIn();
        throw new Error(`The sign-in for ${site} has ended. Open Scan options, sign in again, then start the check.`);
      }
      if ((saved || was) && (await this.waitForSignIn())) {
        if (!this.stopped) this.signedInTo = site;
        return;
      }
    }
    await this.dropSignIn(
      saved || was
        ? `The sign-in for ${site} had ended, so ${was ? 'the rest of ' : ''}the site was checked as a signed-out visitor. Sign in again under Scan options.`
        : `"Check pages behind a login" was on, but no sign-in is saved for ${site}. It was checked as a signed-out visitor. Sign in under Scan options.`,
    );
  }

  private useSignIn(saved: SavedSignIn) {
    // The page that proves the sign-in is asked for again and again. If its address looks
    // like it does something, it is never asked for: the scan then cannot tell when the sign-in ends.
    let risky = false;
    try { risky = actionLike(new URL(saved.page)); } catch { risky = true; }
    this.signIn = risky ? { ...saved, proven: false } : saved;
  }

  /** Asks the site for the page only signed-in visitors get. True also when the app cannot tell. */
  private async signInWorks(): Promise<boolean> {
    const s = this.signIn;
    if (!s?.proven) return true;
    const res = await call<FetchResult>('fetch_page', { url: s.page }).catch(() => null);
    // No answer, "too many requests" or a server fault say nothing about the sign-in.
    if (!res || !res.status || res.status === 429 || res.status >= 500) return true;
    return res.status < 400 && samePage(res.finalUrl, s.page);
  }

  /** Pauses until the person has signed in again and pressed Resume. False if that did not help. */
  private async waitForSignIn(): Promise<boolean> {
    this.needsSignIn = true;
    this.pause();
    // Nobody may come back for hours: the computer may sleep while it waits.
    void call('keep_awake', { on: false }).catch(() => {});
    await this.gate();
    this.needsSignIn = false;
    if (this.stopped) return true;
    void call('keep_awake', { on: true }).catch(() => {});
    const fresh = await call<SavedSignIn | null>('signin_use', { url: this.start }).catch(() => null);
    if (!fresh) return false;
    this.useSignIn(fresh);
    return this.signInWorks();
  }

  private async dropSignIn(note?: string) {
    this.signIn = null;
    this.careful = 0;
    await call('signin_use', { url: null }).catch(() => {});
    if (note) this.report.notes!.push(note);
  }

  /**
   * Counts one answer from the site while signed in. `lost` = the address gave no page to
   * check (an error, the sign-in page, a page already checked, another website): that is
   * what a signed-out visitor gets for a members' page. `odd` = this one looks like it.
   */
  private noteAnswer(item: { url: string; depth: number }, lost: boolean, odd = false) {
    if (!this.signIn?.proven) return;
    this.sinceProof++;
    this.lastAsked = item;
    if (lost && this.dropped.length < 2000) this.dropped.push(item);
    if (odd) this.suspect = true;
  }

  /**
   * Is the scan still signed in? Asked every PROOF_EVERY answers, and sooner when an answer
   * looked like a signed-out visitor's. If the sign-in has ended: with someone there, the scan
   * waits for a new sign-in, then asks again for every address that gave nothing since it last
   * knew it was signed in (`again` puts them back in line). With nobody there, it carries on
   * signed out and says so.
   *
   * Right after a new sign-in the scan goes one address at a time and asks after each one
   * (`careful`). If the sign-in ends again, that one address is what signs out: it is left
   * alone from then on, so a sign-out link the scan did not know cannot loop for ever.
   */
  private async proofStep(again: (items: { url: string; depth: number }[]) => void, force = false) {
    if (!this.signIn?.proven) return;
    const oneByOne = this.careful > 0;
    if (!force && this.sinceProof < (oneByOne ? 1 : this.suspect ? SUSPECT_AFTER : PROOF_EVERY)) return;
    if (oneByOne && this.sinceProof) this.careful--;
    const culprit = oneByOne && this.sinceProof === 1 ? this.lastAsked : null;
    this.sinceProof = 0;
    this.suspect = false;
    if (await this.signInWorks()) {
      this.dropped = [];
      return;
    }
    const at = this.report.pages.length || 1;
    let lost = this.dropped;
    this.dropped = [];
    if (culprit) {
      this.signOutLinks.push(culprit.url);
      for (const k of this.addressKeys(culprit.url)) this.skipped.add(k);
      lost = lost.filter((x) => x.url !== culprit.url);
    }
    const renewed = !this.unattended && (await this.waitForSignIn());
    if (this.stopped) {
      this.report.notes!.push(`The site ended the sign-in near page ${at}, and the scan was stopped there. Pages only members see may be missing after that point.`);
      return;
    }
    if (renewed) {
      this.signOuts++;
      this.firstSignOutAt ||= at;
      again(lost);
      return;
    }
    // Carrying on signed out: the members' pages that gave nothing are not broken links.
    for (const it of lost) delete this.report.linkStatus![it.url];
    await this.dropSignIn(`The site ended the sign-in near page ${at}. The pages after that were checked as a signed-out visitor, and pages only members see were left out.`);
  }

  /** The ways one address is written in this scan: as found, and as the site's main address. */
  private addressKeys(url: string): string[] {
    try {
      const c = this.canon(new URL(url));
      return c === url ? [url] : [url, c];
    } catch {
      return [url];
    }
  }

  /**
   * Signed in: an address on the site that looks like it does something (sign out, delete)
   * is never opened: not as a page, not by the link check, not as a PDF.
   */
  private unsafe(url: string, text = ''): boolean {
    const s = this.signIn;
    if (!s) return false;
    // One link named "Cancel" marks the address for good, also where another link to it has no such name.
    const keys = this.addressKeys(url);
    if (keys.some((k) => this.skipped.has(k))) return true;
    let u: URL;
    try { u = new URL(url); } catch { return false; }
    const host = bareHost(u.hostname);
    if (!s.hosts.some((h) => relatedHosts(host, h)) || !actionLike(u, text)) return false;
    if (this.skipped.size < MAX_SKIPPED) for (const k of keys) this.skipped.add(k);
    return true;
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
      if (this.unsafe(u, l.type === 'a' ? l.text : '')) continue;
      // A frame that shows another page of this site is a page too: nothing else looks inside it.
      if ((l.type === 'a' || l.type === 'iframe') && this.inScope(parsed, depth)) {
        const page = this.canon(parsed);
        if (!this.seen.has(page) && this.holdSub(parsed, page, { pageUrl, depth, l })) continue;
        if (!this.seen.has(page) && this.seen.size < pageLimit(this.settings)) {
          this.seen.add(page);
          // The first page met at another address of the site is asked for next: if that
          // address refuses the scan, that is known now, not hours later.
          if (this.siteOf(parsed) === 'sub' && !this.subMet.has(parsed.host)) {
            this.subMet.add(parsed.host);
            this.queue.unshift({ url: page, depth: depth + 1 });
          } else this.queue.push({ url: page, depth: depth + 1 });
        }
        if (this.seen.has(page)) {
          this.remember(page, pageUrl, l);
          continue;
        }
      }
      if (!this.settings.checkLinks || !this.settings.categories.includes('links')) continue;
      // Pictures: one that was seen loading on a page needs no link check, and one file is
      // checked once, however many sizes of it the pages ask for (photo.jpg?width=300, ?width=400).
      if (l.type === 'img' && !this.linkSeen.has(u)) {
        const file = imageFile(parsed);
        if (file) {
          const known = this.imageFiles.get(file);
          if (l.loaded) {
            if (known !== true) this.imagesShown++;
            this.imageFiles.set(file, true);
            continue;
          }
          if (known === true) continue;
          if (known) {
            // Another size of a file that is being checked: if that check fails, this one is listed too.
            this.remember(u, pageUrl, l);
            if (this.imageSizes.size < 50_000) this.imageSizes.set(u, known);
            continue;
          }
          this.imageFiles.set(file, u);
        }
      }
      this.remember(u, pageUrl, l);
      if (!this.linkSeen.has(u) && !this.seen.has(u)) {
        this.linkSeen.add(u);
        // Picture files wait until every page is checked: most are seen loading on a later page.
        (l.type === 'img' && imageFile(parsed) ? this.imageQueue : this.linkQueue).push(u);
      }
    }
  }

  /** Picture files met so far: true = seen loading on a page, or the address its link check runs under. */
  private imageFiles = new Map<string, string | true>();
  /** Other sizes of a picture file that is link-checked under another address. */
  private imageSizes = new Map<string, string>();
  private imagesShown = 0;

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
        if (this.pagesFinished && this.imageQueue.length) {
          this.takeImageQueue();
          continue;
        }
        if (this.pagesFinished) return;
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      const taken = this.linkQueue.splice(0, LINK_BATCH);
      const batch = taken.filter((u) => !this.unsafe(u));
      let rows: LinkStatusRow[] = [];
      if (!batch.length) rows = [];
      else if (isDesktop) rows = await call<LinkStatusRow[]>('check_links', { urls: batch, concurrency: Math.max(2, Math.ceil(this.speed * 2)) }).catch(() => []);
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
      this.linksDone += taken.length;
      if (this.phase === 'links') this.status = `Checking links: ${this.linkQueue.length} left`;
      this.emit();
    }
  }

  /** The pages are done: check the picture files that no page was seen loading. */
  private takeImageQueue() {
    for (const u of this.imageQueue) {
      let file = '';
      try { file = imageFile(new URL(u)); } catch { /* not an address */ }
      if (file && this.imageFiles.get(file) === true) {
        this.linkSeen.delete(u); // seen loading after all: no check, and not a link that was checked
        this.imagesShown++;
      } else this.linkQueue.push(u);
    }
    this.imageQueue = [];
    if (this.phase === 'links') this.status = `Checking links: ${this.linkQueue.length} left`;
  }

  private pagesFinished = false;
  private kb?: KeyboardPlan;
  private phonePlan = new PhonePlan();
  private scriptsPlan?: ScriptsPlan;

  async run(): Promise<Report> {
    this.runStarted = Date.now();
    this.lastCheckpoint = Date.now();
    this.phase = 'pages';
    await loadEngineSource().catch(() => {});
    if (isDesktop) await call('set_speed', { perSecond: this.speed }).catch(() => {});
    await this.startSignIn();
    await this.useBrowser();
    // The site-wide checks and the sitemap wait for the first page, because the first page
    // can move the whole scan to another address (example.com -> www.example.com).
    let siteIssues: Promise<Issue[]> | null = null;
    let firstDone = this.report.pages.length > 0;
    const startSiteWork = async () => {
      // From here on the site's pages, style sheets and link checks are asked for by the app's
      // own browser engine, as a visitor's browser would (see browser.rs). A site's guard that
      // shuts out other programs after a hundred pages lets a browser carry on. A scan that
      // uses a saved sign-in keeps the plain downloader, which holds the sign-in.
      await this.useBrowser();
      siteIssues ??= this.settings.categories.includes('ai') ? this.siteChecks().catch(() => [] as Issue[]) : Promise.resolve([] as Issue[]);
      // The sitemap is read while pages are checked: a big site has many sitemap files,
      // and the first page must not wait for all of them.
      if (this.sitemapsRead || this.sitemapJob) return;
      this.sitemapJob = this.addSitemapPages().catch(() => {}).finally(() => { this.sitemapJob = null; });
    };
    // Download a few pages ahead, but never more at once than the speed limit allows for.
    const prefetch = this.speed >= 3 ? 4 : 2;
    if (isDesktop) void call('keep_awake', { on: true }).catch(() => {});
    const linkWorkers = [this.linkWorker(), this.linkWorker(), this.pdfWorker()];
    type Item = { url: string; depth: number };
    const inflight = this.inflight;
    // After a new sign-in: ask again for the addresses that gave nothing while signed out,
    // and for the ones still on their way (they were asked for while signed out too).
    const again = (items: Item[]) => {
      const back = [...items, ...[...inflight.values()].map((x) => x.item)];
      inflight.clear();
      this.fetchGen++; // pages waiting for their turn are not asked for after all
      this.careful = Math.min(back.length, CAREFUL_MAX);
      for (const it of back.reverse()) {
        this.leftSite = this.leftSite.filter((u) => u !== it.url);
        this.queue.unshift(it);
      }
    };
    let ticks = 0;
    const tick = setInterval(() => {
      if (isDesktop && ++ticks % 5 === 0)
        void call<[number, number]>('speed_status').then(([now, chosen]) => { this.slowed = now > chosen * 1.5; this.gapMs = now; }, () => {});
      this.emit();
    }, 1000);
    try {
      if (firstDone) await startSiteWork();
      // Is there more to do? Out of pages, a signed-in scan takes one last look, so a sign-in
      // that ended in the final pages is not missed: after a new sign-in, the addresses that
      // gave nothing are back in line.
      const more = async () => {
        if (this.stopped) return false;
        if (this.queue.length || inflight.size || this.later.length) return true;
        // The sitemap may still add pages: wait for it before calling the scan done.
        if (this.sitemapJob) {
          await this.sitemapJob;
          return !this.stopped;
        }
        if (!this.signIn?.proven || !this.sinceProof) return false;
        await this.proofStep(again, true);
        return !this.stopped && this.queue.length > 0;
      };
      // Out of pages while a question about another address is open: wait a little for the answer.
      const moreOrAnswer = async () => (await more()) || this.waitSubAnswer();
      while (await moreOrAnswer()) {
        await this.gate();
        await this.proofStep(again);
        // No linked page is waiting: take the next page that only the sitemap lists.
        while (!this.queue.length && this.later.length && this.seen.size < pageLimit(this.settings)) {
          const url = this.later.shift()!;
          if (this.seen.has(url)) continue;
          this.seen.add(url);
          this.queue.push({ url, depth: 1 });
        }
        // The first page goes alone: where it ends up decides which site this is.
        const ahead = firstDone && !this.careful ? prefetch : 1;
        while (inflight.size < ahead && this.queue.length && this.report.pages.length + inflight.size < pageLimit(this.settings)) {
          const item = this.queue.shift()!;
          if (this.done.has(item.url)) continue; // reached earlier through another address
          if (this.unsafe(item.url)) continue; // signed in: never open an address that does something
          inflight.set(item.url, { item, got: this.fetchPage(item.url).then((res) => ({ item, res })) });
        }
        if (!inflight.size) {
          if (this.queue.length || this.later.length) break; // the page limit is reached
          continue; // nothing left that may be opened
        }
        const { item, res } = await Promise.race([...inflight.values()].map((x) => x.got));
        inflight.delete(item.url);
        await this.gate();
        if (this.stopped) break;
        // The site wants a person to prove they are one. The scan never answers that itself:
        // it waits for someone to pass the check in the window it shows. Nobody there (a
        // scheduled scan): the page is left out, and never reported as a broken link.
        const sub = this.subHost(item.url);
        if (sub && (res.error === 'check' || this.subBlocked.has(sub))) {
          // A sub-site wants proof of a person (or was set aside while this page was on its
          // way): the scan does not stop for it. Its pages wait aside and the person is told.
          this.blockSub(sub, res.error === 'check', item, true);
          continue;
        }
        if (res.error === 'check') {
          const tries = (this.checkTries.get(item.url) ?? 0) + 1;
          this.checkTries.set(item.url, tries);
          if (!this.unattended && tries <= 3) {
            this.queue.unshift(item);
            // Pages already on their way were asked for before the check: ask again after it.
            for (const x of inflight.values()) this.queue.unshift(x.item);
            inflight.clear();
            this.fetchGen++; // pages waiting for their turn are not asked for after all
            await this.waitForPerson(item.url);
            continue;
          }
          this.blockedByCheck.push(item.url);
          this.linksDone++;
          // A scheduled scan stops asking once the site refuses page after page.
          if (this.unattended && ++this.refusedInARow >= REFUSED_IN_A_ROW) {
            this.checkGaveUp = this.queue.length + this.later.length;
            break;
          }
          continue;
        }
        // The site is busy ("too many requests"): the page goes to the back of the line and is
        // asked for again later, instead of being reported as broken.
        if (res.status === 429 || res.status === 503) {
          const tries = (this.busyTries.get(item.url) ?? 0) + 1;
          this.busyTries.set(item.url, tries);
          if (tries <= 3) {
            this.queue.push(item);
            continue;
          }
        }
        // The site refused the scan (bot protection, or a page only some visitors may see). The
        // page is not broken: it is listed as refused, and never counted as a broken link.
        const refused = REFUSED.has(res.status);
        this.report.linkStatus![item.url] = refused ? { status: 200, note: `answered ${res.status} (the site refused the scan)` } : res.status ? { status: res.status } : { status: 0, note: res.error ?? 'could not connect' };
        if (refused && sub) {
          // A sub-site that never gave a page refuses its first one, or one that worked refuses
          // page after page: set it aside and carry on.
          this.refusedPages.add(item.url);
          const n = (this.subRefused.get(sub) ?? 0) + 1;
          this.subRefused.set(sub, n);
          if (!this.subGood.has(sub) || n >= REFUSED_IN_A_ROW) this.blockSub(sub, false, item, false);
        } else if (refused) {
          this.refusedPages.add(item.url);
          this.refusedLately.push(item);
          // A page refused a second time (after Resume) stays refused: it does not make the scan
          // stop and ask again, or Resume would ask for the same pages for ever.
          const second = this.askedAgain.has(item.url);
          const limit = this.carryOn ? REFUSED_GIVE_UP : REFUSED_IN_A_ROW;
          if (!second && ++this.refusedInARow >= limit && !this.signIn?.proven) {
            if (this.unattended || this.carryOn) {
              this.checkGaveUp = this.queue.length + this.later.length;
              this.linksDone++;
              break;
            }
            // Someone is there: stop asking, and say so. On Resume the refused pages are asked
            // for again (until then they stay listed as refused, in case the scan is stopped).
            this.refusedInARow = 0;
            const again = this.refusedLately.splice(0);
            for (const x of inflight.values()) this.queue.unshift(x.item);
            inflight.clear();
            this.fetchGen++; // pages waiting for their turn are not asked for after all
            for (const it of again.reverse()) this.queue.unshift(it);
            for (const it of again) this.askedAgain.add(it.url);
            this.refusedNow = again.map((x) => x.url);
            this.keepsRefusing = true;
            this.pause();
            await this.gate();
            this.keepsRefusing = false;
            continue;
          }
        } else if (res.html) {
          if (sub) { this.subGood.add(sub); this.subRefused.delete(sub); }
          this.refusedInARow = 0;
          this.refusedLately = [];
          this.refusedPages.delete(item.url);
        }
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
          this.noteAnswer(item, true, res.status === 401 || res.status === 403);
          continue;
        }
        const final = new URL(normalizeUrl(res.finalUrl || item.url));
        // The address typed in sends visitors somewhere else (example.com -> www.example.com,
        // http -> https, an old name -> the new one). That is the site to check.
        if (first && final.origin !== this.origin) this.moveTo(final);
        // "This folder only" means the folder the start page really lives in (/shop -> /shop/).
        else if (first) this.folder = final.pathname.replace(/[^/]*$/, '');
        if (first) await startSiteWork();
        // Signed in, and the answer is the sign-in page instead of the page asked for: the
        // scan has been signed out (or may not see this page). It is not a page to check.
        const si = this.signIn;
        if (si?.proven && si.gate && onGate(final.href, si.gate, si.page) && !onGate(item.url, si.gate, si.page)) {
          this.noteAnswer(item, true, true);
          continue;
        }
        // A step of signing in that hands the visitor on (OAuth, single sign-on): an empty page
        // that is gone in a moment, made by the sign-in service. It is not a page of the site.
        if (signInStep(final)) {
          this.noteAnswer(item, true, true);
          continue;
        }
        if (!this.siteOf(final)) {
          this.leftSite.push(item.url); // a page of the site that redirects to another website
          this.noteAnswer(item, true, true);
          continue;
        }
        const finalUrl = this.canon(final);
        if (this.done.has(finalUrl)) {
          // Two addresses, one page: already checked. (Signed in, it can also be the sign-in page again.)
          this.noteAnswer(item, true, true);
          continue;
        }
        this.noteAnswer(item, false);
        this.done.add(finalUrl);
        this.current = finalUrl;
        this.status = 'Checking ' + finalUrl;
        this.emit();
        const host = this.host();
        if (!host) throw new Error('The scan window closed.');
        // Desktop: fetch the page's style sheets once each (they count toward the speed limit)
        // and put them in the page, so the checker can read every style rule.
        if (isDesktop) await this.loadCss(res.html, finalUrl);
        const page = await scanHtml(res.html, finalUrl, this.settings, host, isDesktop ? (href) => this.css.get(href) ?? null : undefined, await this.newSheets(res.html, finalUrl), (this.kb ??= new KeyboardPlan(this.settings, this.report.pages)), this.phonePlan, (this.scriptsPlan ??= new ScriptsPlan(this.settings, this.report.pages)));
        page.status = res.status;
        page.stats.bytes = res.bytes;
        // A slow answer may be one busy moment of the server: ask once more, keep the faster time.
        let twice = false;
        if ((res.ms ?? 0) > SLOW_PAGE_MS && this.settings.categories.includes('usability') && !this.stopped) {
          const again = await this.fetchPage(item.url).catch(() => null);
          if (again && again.status < 400 && again.ms) {
            twice = true;
            res.ms = Math.min(res.ms!, again.ms);
          }
        }
        noteDownloadTime(page, res.ms, this.settings.categories, twice);
        if (res.cookies?.length && this.settings.categories.includes('privacy')) page.issues.push(...cookieIssues(res.cookies, finalUrl, this.cookiesSeen));
        // A tool of another company must never be able to end the scan of the site.
        await this.addFrameFindings(page).catch(() => {});
        this.interner.intern(page);
        this.handleLinks(finalUrl, item.depth, page.links);
        this.collectPdfs(finalUrl, page.links);
        page.links = [];
        this.report.pages.push(page);
        this.notePage(page);
        this.pageClock.done(this.activeMs());
        this.linksDone++;
        this.status = 'Downloading ' + (this.queue[0]?.url ?? '...');
        this.emit();
        if (Date.now() - this.lastCheckpoint > CHECKPOINT_EVERY_MS) await this.checkpoint();
      }
      // The page limit ended the scan before its last look at the sign-in: say so if it is gone.
      if (!this.stopped && this.signIn?.proven && this.sinceProof && !(await this.signInWorks()))
        await this.dropSignIn('The site ended the sign-in near the end of the scan. Some of the last pages only members see may be missing.');
      this.closeSubQuestions();
      this.pagesFinished = true;
      if (!this.stopped && (this.linkQueue.length || this.imageQueue.length)) {
        this.phase = 'links';
        this.status = `Checking links: ${this.linkQueue.length + this.imageQueue.length} left`;
        this.emit();
      }
      await Promise.all(linkWorkers);
    } finally {
      clearInterval(tick);
      this.pagesFinished = true;
      if (isDesktop) void call('keep_awake', { on: false }).catch(() => {});
      if (isDesktop && this.browserSite !== undefined) void call('browser_site', { origin: null }).catch(() => {});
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
    if (this.signedInTo)
      this.report.notes!.unshift(`Checked while signed in to ${this.signedInTo}. This report covers pages behind the login, and parts of them (a name, an order) may show in it. Think before you share it.`);
    if (this.signOuts)
      this.report.notes!.push(`The site ended the sign-in ${this.signOuts === 1 ? 'once' : this.signOuts + ' times'} during the scan (first near page ${this.firstSignOutAt}). The scan carried on after a new sign-in. A few pages around ${this.signOuts === 1 ? 'that moment' : 'those moments'} may have been checked as a signed-out visitor.`);
    // Addresses in notes are shown without the part after "?": it can hold a one-time code.
    const bare = (u: string) => { try { const x = new URL(u); return x.origin + x.pathname + (x.search ? '?...' : ''); } catch { return u; } };
    if (this.signOutLinks.length)
      this.report.notes!.push(`${this.signOutLinks.length === 1 ? 'This address' : 'These addresses'} signed the scan out when it was opened, so ${this.signOutLinks.length === 1 ? 'it was' : 'they were'} left alone after that: ${this.signOutLinks.slice(0, 5).map(bare).join(', ')}`);
    if (this.skipped.size) {
      const list = [...new Set([...this.skipped].map(bare))];
      this.report.notes!.push(`${list.length}${list.length >= MAX_SKIPPED ? ' or more' : ''} address${list.length === 1 ? ' was' : 'es were'} not opened, because the scan was signed in and ${list.length === 1 ? 'it looks' : 'they look'} like ${list.length === 1 ? 'it does' : 'they do'} something (sign out, delete, cancel): ${list.slice(0, 5).join(', ')}${list.length > 5 ? ' ...' : ''}`);
    }
    if (this.blockedByCheck.length) {
      const n = this.blockedByCheck.length;
      this.report.notes!.push(`${n} page${n === 1 ? ' was' : 's were'} not checked: the site asked for proof that a person is visiting, and nobody passed its check${this.unattended ? ' (a scheduled scan has nobody there to do it)' : ''}. ${n === 1 ? 'It is' : 'They are'} not counted as broken links: ${this.blockedByCheck.slice(0, 3).join(', ')}${n > 3 ? ' ...' : ''}`);
    }
    if (this.refusedPages.size) {
      const n = this.refusedPages.size;
      this.report.notes!.push(`The site refused the scan on ${n} page${n === 1 ? '' : 's'} (often bot protection, or pages only some visitors may see). ${n === 1 ? 'It was' : 'They were'} not checked, and ${n === 1 ? 'is' : 'are'} not counted as broken links: ${[...this.refusedPages].slice(0, 3).join(', ')}${n > 3 ? ' ...' : ''}`);
    }
    if (this.checkGaveUp) this.report.notes!.push(`The scan stopped asking for pages after the site refused ${this.carryOn ? REFUSED_GIVE_UP : REFUSED_IN_A_ROW} in a row. ${this.checkGaveUp.toLocaleString()} more pages were found but not checked. ${this.carryOn ? 'The site most likely blocks the scan. Ask the site owner to allow it, or scan at a slower speed.' : "Run the scan yourself (not on a schedule) to pass the site's check by hand."}`);
    for (const x of this.subLeftOut) {
      const n = x.pages > 0 ? ` ${x.pages.toLocaleString()} page${x.pages === 1 ? '' : 's'} found there ${x.pages === 1 ? 'was' : 'were'} not checked.` : ' Its pages were not checked.';
      this.report.notes!.push(`${x.host} is part of this site at its own address. ${x.why === 'check' ? 'It wanted proof that a person is visiting, and nobody gave it.' : x.why === 'refused' ? 'It refused the scan (often bot protection).' : 'It refused the scan, and you chose to leave it out.'}${n} Another company may run that address (a shop or a booking service).`);
    }
    if (this.stopped) this.report.notes!.push(`The scan was stopped early after ${this.report.pages.length} pages.`);
    if (this.settings.maxPages > 0 && this.seen.size >= this.settings.maxPages) this.report.notes!.push(`Stopped at the page limit (${this.settings.maxPages} pages). Raise it in Scan options to check more.`);
    if (!isDesktop) this.report.notes!.push('From a browser, links to other sites can only be checked for "does the site answer". The desktop app checks them fully.');
    if (this.settings.runScripts && !this.settings.scriptsEvery) {
      const ran = this.report.pages.filter((p) => p.stats.scripts).length;
      if (ran && ran < this.report.pages.filter((p) => !p.error).length)
        this.report.notes!.push(`The pages' own scripts ran on ${ran} page${ran === 1 ? '' : 's'}: a few of each layout, and every page that is empty without them. A problem that only shows with scripts on is listed for those pages; other pages of the same layout very likely have it too.`);
    }
    this.report.notes!.push(`Scan took ${fmtDuration(this.stats.elapsedMs)}.`);
    // A picture file whose check failed: its other sizes are broken too.
    for (const [size, checked] of this.imageSizes) {
      const st = this.report.linkStatus![checked];
      if (st && (st.status >= 400 || st.status === 0)) this.report.linkStatus![size] = st;
    }
    if (this.imagesShown) this.report.notes!.push(`${this.imagesShown.toLocaleString()} picture${this.imagesShown === 1 ? ' was' : 's were'} seen loading on the pages, so ${this.imagesShown === 1 ? 'its address was' : 'their addresses were'} not checked a second time.`);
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
    if (this.framesOver) this.report.notes!.push(`The site uses more than ${MAX_FRAMES} different tools from other companies. The first ${MAX_FRAMES} were looked at; the others still need a check by hand.`);
    if (this.pdfsOver) this.report.notes!.push(`The site links to more than ${MAX_PDFS} PDF files. The first ${MAX_PDFS} were opened and checked; the others still need a check by hand.`);
    finalizeReport(this.report);
    if (isDesktop && !this.noCheckpoint) void call('checkpoint_clear').catch(() => {});
    this.phase = 'done';
    this.emit();
    return this.report;
  }

  private async checkpoint() {
    this.lastCheckpoint = Date.now();
    if (!isDesktop || this.noCheckpoint) return;
    const cp: CrawlCheckpoint = {
      kind: 'site-scan-checkpoint',
      start: this.start,
      scope: this.scope,
      settings: this.settings,
      report: packReport(this.report),
      // Pages on their way, and members' pages that gave nothing while signed out, are asked for again.
      queue: [...[...this.inflight.values()].map((x) => x.item), ...(this.signIn?.proven ? this.dropped : []), ...this.queue, ...[...this.subHeld.values()].flatMap((h) => h.items)],
      seen: [...this.seen],
      linkQueue: [...this.linkQueue, ...this.imageQueue],
      linkSeen: [...this.linkSeen],
      occ: Object.fromEntries(this.occ),
      elapsedMs: this.stats.elapsedMs,
      savedAt: new Date().toISOString(),
      sitemapsRead: this.sitemapsRead,
      later: this.later,
      signedInTo: this.signedInTo || undefined,
      skipped: this.skipped.size ? [...this.skipped] : undefined,
      subAnswer: this.subAnswer.size ? Object.fromEntries(this.subAnswer) : undefined,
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
