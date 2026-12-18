// Runs scans from the web app. Each page is loaded into a sandboxed,
// invisible frame together with engine.js, which checks it and posts the
// result back. Page scripts are switched off unless the user turns them on.

import type { LinkInfo, PageResult, Report, ScanSettings } from '../shared/types';
import { pageLimit } from '../shared/types';
import { finalizeReport, makeReport, newId, noteDownloadTime } from '../shared/report';
import { htmlChecks, sheetChecks, type Sheet } from './source';
import { spellCheck } from './spell';

export const VIRTUAL_ORIGIN = 'https://site.invalid';

export interface ScanProgress {
  phase: 'pages' | 'links' | 'done';
  done: number;
  total: number;
  current?: string;
  log: { url: string; issues: number; error?: string }[];
}

export class BlockedError extends Error {
  constructor(public url: string) {
    super('The site would not let this page read it (it blocks cross-site requests).');
  }
}

type Progress = (p: ScanProgress) => void;

export function engineUrl(): string {
  return new URL('engine.js', document.baseURI).href;
}

let engineSource: string | null = null;

/** Loads the checker's code once so every page can carry it inline. */
export async function loadEngineSource(): Promise<void> {
  if (engineSource) return;
  const text = await (await fetch(engineUrl())).text();
  // "<\/script" means the same thing to JavaScript but does not end the tag.
  engineSource = text.replace(/<\/script/gi, '<\\/script');
}

/**
 * Put in front of a page's own scripts. A scan must not change anything on the site or
 * show up as a visitor: this stops what the scripts try to SEND (visitor counters, ad and
 * analytics beacons, cart changes). What they only read still works, so pages that build
 * themselves with scripts are still checked as visitors see them.
 */
const QUIET_SCRIPTS = `(function(){
var T=/(^|\\.)(google-analytics\\.com|analytics\\.google\\.com|doubleclick\\.net|googleadservices\\.com|googlesyndication\\.com|clarity\\.ms|hotjar\\.com|hotjar\\.io|bat\\.bing\\.com|ct\\.pinterest\\.com|analytics\\.tiktok\\.com|px\\.ads\\.linkedin\\.com|tr\\.snapchat\\.com|static-tracking\\.klaviyo\\.com|monorail-edge\\.shopifysvc\\.com|otlp-http-production\\.shopifysvc\\.com|stats\\.wp\\.com|plausible\\.io|matomo\\.cloud|segment\\.io|mixpanel\\.com|amplitude\\.com|fullstory\\.com|sentry\\.io)$/i;
var W=/\\/(collect|track(ing)?|beacon|analytics|telemetry|monorail|pixel|produce_batch)(\\/|\\.|$)|\\/cart(\\/|\\.|$)|\\/checkouts?(\\/|$)|\\/shopify_pay\\//i;
function stop(method,url){
  var u;try{u=new URL(String(url),document.baseURI)}catch(e){return false}
  if(!/^https?:$/.test(u.protocol))return false;
  if(T.test(u.hostname)||(/(^|\\.)facebook\\.com$/i.test(u.hostname)&&/^\\/tr\\/?$/.test(u.pathname)))return true;
  var m=String(method||'GET').toUpperCase();
  if(m==='GET'||m==='HEAD')return false;
  if(m!=='POST')return true;
  return W.test(u.pathname);
}
try{navigator.sendBeacon=function(){return true}}catch(e){}
var f=window.fetch;
if(f)window.fetch=function(input,init){
  var url=input&&input.url?input.url:input,method=(init&&init.method)||(input&&input.method)||'GET';
  if(stop(method,url))return Promise.resolve(new Response(null,{status:204,statusText:'Not sent by the scan'}));
  return f.apply(this,arguments);
};
var X=window.XMLHttpRequest;
if(X){var open=X.prototype.open,send=X.prototype.send;
  X.prototype.open=function(method,url){this.__fsStop=stop(method,url);return open.apply(this,arguments)};
  X.prototype.send=function(){
    if(!this.__fsStop)return send.apply(this,arguments);
    var x=this;setTimeout(function(){try{x.dispatchEvent(new ProgressEvent('error'));x.dispatchEvent(new ProgressEvent('loadend'))}catch(e){}},0);
  };
}
var d=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,'src');
if(d&&d.set)Object.defineProperty(HTMLImageElement.prototype,'src',{configurable:true,enumerable:d.enumerable,get:d.get,set:function(v){if(stop('GET',v))return;d.set.call(this,v)}});
})();`;

const NON_PAGE = /\.(pdf|jpe?g|png|gif|webp|svg|avif|ico|zip|rar|7z|gz|mp4|mp3|wav|webm|mov|avi|docx?|xlsx?|pptx?|csv|txt|xml|json|js|css|woff2?|ttf|eot|exe|dmg|apk)$/i;

// ---------- one page in the frame ----------

/** The two frames a page is checked in (see EngineOptions.part), and the widths the second one goes through. */
type Part = 'main' | 'sizes';
/** Other screen sizes looked at on the pages that get the full phone checks: a small laptop, a tablet. */
export const OTHER_WIDTHS = [1280, 768];
/** The wide screen every page is checked and shown at, and the phone screen next to it. */
export const DESKTOP = { width: 1920, height: 1080 };
export const PHONE = { width: 320, height: 693 };
const heightFor = (w: number) => (w <= 400 ? PHONE.height : w <= 800 ? 1024 : w <= 1300 ? 720 : DESKTOP.height);

function prepareHtml(html: string, pageUrl: string, settings: ScanSettings, id: string, inlineCss?: (href: string) => string | null, keyboard = false, phoneDeep = false, part?: Part): string {
  const hadDoctype = /^\s*(<!--[\s\S]*?-->\s*)*<!doctype/i.test(html);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Disarm what could run or navigate inside the sandbox.
  if (!settings.runScripts)
    doc.querySelectorAll('script').forEach((s) => {
      if (s.type && !/javascript|module|^$/i.test(s.type)) return; // JSON-LD etc. stay as data
      s.setAttribute('type', 'text/sitescan-disabled');
    });
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      if (/^on[a-z]+$/i.test(a.name)) {
        el.setAttribute('data-fs-' + a.name.toLowerCase(), a.value);
        el.removeAttribute(a.name);
      }
    }
  });
  doc.querySelectorAll('meta[http-equiv]').forEach((m) => {
    m.setAttribute('data-fs-http-equiv', m.getAttribute('http-equiv') || '');
    m.removeAttribute('http-equiv');
  });
  // Scripts with a charset are checked in the source code the site sent (see htmlChecks);
  // the in-page check then only looks at the ones added while the page runs.
  doc.querySelectorAll('script[charset]').forEach((s) => s.setAttribute('data-fs-sent', ''));
  // Resolve relative addresses against the real page address.
  const existing = doc.querySelector('base[href]');
  let baseHref = pageUrl;
  if (existing) {
    try {
      baseHref = new URL(existing.getAttribute('href')!, pageUrl).href;
    } catch {
      /* keep page url */
    }
    existing.setAttribute('href', baseHref);
  } else {
    const b = doc.createElement('base');
    b.href = pageUrl;
    doc.head.prepend(b);
  }
  if (settings.runScripts) {
    const quiet = doc.createElement('script');
    quiet.setAttribute('data-sitescan', '');
    quiet.textContent = QUIET_SCRIPTS;
    doc.head.prepend(quiet); // before every script of the page
  }
  if (inlineCss)
    doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((l) => {
      const css = inlineCss(new URL(l.getAttribute('href')!, baseHref).href);
      if (css == null) return;
      const st = doc.createElement('style');
      st.setAttribute('data-fs-from', l.getAttribute('href')!);
      const media = l.getAttribute('media');
      if (media) st.setAttribute('media', media);
      st.textContent = css;
      l.replaceWith(st);
    });
  // Trying keyboard focus inside the page can pull focus out of the app; skip it while someone is typing.
  const el = document.activeElement;
  const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
  // The wide-screen frame loads every picture, so the browser says which ones work and the
  // link check does not have to ask for them again. Only when links are checked; the phone
  // frame shares the browser's store of downloaded files, so it does not ask a second time.
  const loadPictures = part === 'main' && !!settings.checkLinks && settings.categories.includes('links');
  const opts = JSON.stringify({ pageUrl, settings, focusCheck: !typing && part !== 'sizes', keyboard, phoneDeep, part, sizes: part === 'sizes' && phoneDeep ? OTHER_WIDTHS : undefined, loadPictures }).replace(/</g, '\\u003c');
  const boot = doc.createElement('script');
  // The desktop app puts the checker straight into the page (no extra request);
  // the browser version loads it by address.
  if (engineSource) boot.textContent = engineSource;
  else boot.src = engineUrl();
  const run = doc.createElement('script');
  // With the page's own scripts on, wait until the page stops changing (a third of a second
  // of quiet, three seconds at most): scripts often build the page after it has loaded.
  const ready = settings.runScripts
    ? `function(){var t,end=setTimeout(go,3000),fin=function(){mo.disconnect();clearTimeout(end);go()},mo=new MutationObserver(function(){clearTimeout(t);t=setTimeout(fin,300)});mo.observe(document.documentElement,{childList:true,subtree:true,characterData:true});t=setTimeout(fin,300)}`
    : `function(){setTimeout(go,50)}`;
  run.textContent = `(function(){var go=function(){window.SiteScanner&&SiteScanner.childRun(${JSON.stringify(id)},${opts})},ready=${ready};if(document.readyState==='complete')ready();else{addEventListener('load',ready);setTimeout(go,5000)}})();`;
  boot.setAttribute('data-sitescan', '');
  run.setAttribute('data-sitescan', '');
  (doc.body ?? doc.documentElement).append(boot, run);
  return (hadDoctype ? '<!DOCTYPE html>\n' : '') + doc.documentElement.outerHTML;
}

/**
 * Checks one page: the in-page checker (in the locked-down frame), then the
 * checks on the original source code, the spelling check, and the links in the
 * original HTML (page scripts can remove links, e.g. a shop widget).
 * `sheets` are style sheet files to check (each file once per scan).
 */
/** Findings a page's own scripts often put right just after it loads. */
const SCRIPT_FIXED = new Set(['scrollable-region-focusable']);

export async function scanHtml(
  html: string,
  pageUrl: string,
  settings: ScanSettings,
  host: HTMLElement,
  inlineCss?: (href: string) => string | null,
  sheets: Sheet[] = [],
  plan?: KeyboardPlan,
  phonePlan?: PhonePlan,
  scriptsPlan?: ScriptsPlan,
): Promise<PageResult> {
  const layout = layoutKey(html);
  // The page's own scripts: on a few pages of each layout, unless every page was asked for.
  const withScripts = settings.runScripts && (scriptsPlan ? scriptsPlan.take(layout) : true);
  if (!withScripts && settings.runScripts) settings = { ...settings, runScripts: false };
  const keyboard = plan ? plan.take(layout) : settings.keyboard !== 'off';
  // The full checks at the other screen sizes: a few pages of each layout (every page of a short
  // job), or every page when that was asked for.
  const phoneDeep = settings.phone !== false && (settings.sizesEvery || (phonePlan ? phonePlan.take(layout) : true));
  // Two frames at once: the wide screen (never resized, so its view does not jump), and next
  // to it the same page at the phone width, which also goes through the other screen sizes
  // on the pages that get the full checks.
  const otherSizes = settings.categories.includes('accessibility') && settings.phone !== false;
  const both = (s: ScanSettings) =>
    Promise.all([
      scanInFrame(html, pageUrl, s, host, inlineCss, keyboard, false, 'main'),
      otherSizes ? scanInFrame(html, pageUrl, s, host, inlineCss, false, phoneDeep, 'sizes') : null,
    ]);
  let [page, sizes] = await both(settings);
  // A page that is almost empty until its scripts run: look again with the scripts on,
  // or most of what visitors see would never be checked.
  if (!page.error && page.needsScripts && !settings.runScripts) {
    const [again, sizesAgain] = await both({ ...settings, runScripts: true });
    if (!again.error && again.stats.elements > page.stats.elements) {
      // Keep the first look's finding that the content only exists after scripts run.
      again.issues.push(...page.issues.filter((i) => i.rule === 'ai-js-only-content'));
      page = again;
      sizes = sizesAgain;
      page.stats.scripts = true;
    }
  } else if (withScripts && !page.error) page.stats.scripts = true;
  // Findings the page's own scripts are known to put right once the page has loaded (a wide
  // table made scrollable from the keyboard): seen without scripts, they are looked at again
  // with the scripts running, and kept only if they are still there.
  if (!settings.runScripts && !page.stats.scripts) {
    const early = (r: PageResult | null) => !!r && !r.error && r.issues.some((i) => SCRIPT_FIXED.has(i.rule));
    const still = async (r: PageResult, part: 'main' | 'sizes') => {
      const again = await scanInFrame(html, pageUrl, { ...settings, runScripts: true }, host, inlineCss, false, part === 'sizes' && phoneDeep, part);
      if (!again.error) r.issues = r.issues.filter((i) => !SCRIPT_FIXED.has(i.rule) || again.issues.some((a) => a.rule === i.rule));
    };
    if (early(page)) await still(page, 'main');
    if (sizes && early(sizes)) await still(sizes, 'sizes');
  }
  if (!page.error && sizes && !sizes.error) addOtherSizes(page, sizes, settings, phoneDeep);
  delete page.needsScripts;
  page.layout = layout;
  if (page.error) {
    delete page.words;
    return page;
  }
  const extra = [...htmlChecks(html), ...sheets.flatMap(sheetChecks)];
  page.issues.push(...extra.filter((i) => settings.categories.includes(i.category)));
  if (settings.categories.includes('usability')) await spellCheck(page);
  delete page.words;
  page.links.push(...rawLinks(html, pageUrl, page.links));
  return page;
}

// ---------- keyboard test: a few pages of each layout ----------

/** Pages keyboard-tested per layout, and at most this many pages in all, in "layouts" mode. */
export const KB_PER_LAYOUT = 3;
export const KB_MAX_PAGES = 300;

/**
 * A short code for the page's layout (template). Pages built from the same template
 * (every product page, every blog post) get the same code: the page's body classes
 * and the outline of its top-level structure, without ids or numbers.
 */
export function layoutKey(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  if (!body) return 'none';
  const clean = (el: Element) => [...el.classList].filter((c) => !/\d/.test(c) && c.length < 40).sort();
  const parts: string[] = [clean(body).join('.')];
  const walk = (el: Element, depth: number) => {
    for (const k of el.children) {
      if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|LINK|META|svg)$/i.test(k.tagName)) continue;
      parts.push(depth + k.tagName.toLowerCase() + (clean(k)[0] ? '.' + clean(k)[0] : ''));
      if (depth < 2) walk(k, depth + 1);
    }
  };
  walk(body, 0);
  let h = 5381;
  for (const ch of parts.join('|')) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/** Decides which pages get the keyboard test. Rebuilt from a report's pages when a scan resumes. */
export class KeyboardPlan {
  private counts = new Map<string, number>();
  private total = 0;
  constructor(private settings: ScanSettings, pages: PageResult[] = []) {
    for (const p of pages)
      if (p.layout && p.stats.tabStops !== undefined) {
        this.counts.set(p.layout, (this.counts.get(p.layout) ?? 0) + 1);
        this.total++;
      }
  }
  take(layout: string): boolean {
    const mode = this.settings.keyboard ?? 'all';
    if (mode === 'off' || !this.settings.categories.includes('accessibility')) return false;
    if (mode === 'layouts' && ((this.counts.get(layout) ?? 0) >= KB_PER_LAYOUT || this.total >= KB_MAX_PAGES)) return false;
    this.counts.set(layout, (this.counts.get(layout) ?? 0) + 1);
    this.total++;
    return true;
  }
}

/** Pages checked with their own scripts running, per layout and in all, unless every page is asked for. */
export const SCRIPTS_PER_LAYOUT = 3;
export const SCRIPTS_MAX_PAGES = 300;

/**
 * Decides which pages run their own scripts. A page's scripts ask the site for far more than
 * the page itself (often hundreds of requests), and pages of one layout run the same scripts,
 * so a few pages of each layout find what the scripts do. Rebuilt from a report's pages on resume.
 */
export class ScriptsPlan {
  private counts = new Map<string, number>();
  private total = 0;
  constructor(private settings: ScanSettings, pages: PageResult[] = []) {
    for (const p of pages)
      if (p.layout && p.stats.scripts) {
        this.counts.set(p.layout, (this.counts.get(p.layout) ?? 0) + 1);
        this.total++;
      }
  }
  take(layout: string): boolean {
    if (!this.settings.runScripts) return false;
    if (!this.settings.scriptsEvery && ((this.counts.get(layout) ?? 0) >= SCRIPTS_PER_LAYOUT || this.total >= SCRIPTS_MAX_PAGES)) return false;
    this.counts.set(layout, (this.counts.get(layout) ?? 0) + 1);
    this.total++;
    return true;
  }
}

/** Pages that get the full checks on a phone-size screen: a few of each layout. */
export const PHONE_PER_LAYOUT = 3;
export const PHONE_MAX_PAGES = 300;

/**
 * Decides which pages get the full phone-size checks. What only a phone shows (the menu
 * button, the phone menu) comes from the page template, so a few pages of each layout find it.
 * Every page still gets the quick sideways-scroll check.
 */
export class PhonePlan {
  private counts = new Map<string, number>();
  private total = 0;
  take(layout: string): boolean {
    if ((this.counts.get(layout) ?? 0) >= PHONE_PER_LAYOUT || this.total >= PHONE_MAX_PAGES) return false;
    this.counts.set(layout, (this.counts.get(layout) ?? 0) + 1);
    this.total++;
    return true;
  }
}

/** Adds what the looks at other screen sizes found, without what the wide screen already has. */
function addOtherSizes(page: PageResult, sizes: PageResult, settings: ScanSettings, deep: boolean) {
  const have = new Set(page.issues.flatMap((i) => i.nodes.map((n) => i.rule + '|' + n.selector)));
  // Which sizes were looked at, and how many problems only each of them showed.
  const tally: NonNullable<PageResult['stats']['sizes']> = deep ? { laptop: 0, tablet: 0, phone: 0 } : { phone: 0 };
  const sizeOf = (rule: string, note?: string): keyof typeof tally => {
    const w = Number(/\((\d+)px wide\)/.exec(note ?? '')?.[1] ?? (rule === 'a11y-reflow' ? PHONE.width : 0));
    return w >= 1000 ? 'laptop' : w > 400 ? 'tablet' : 'phone';
  };
  for (const s of sizes.issues) {
    if (!settings.categories.includes(s.category)) continue;
    const nodes = s.nodes.filter((n) => !have.has(s.rule + '|' + n.selector));
    if (!nodes.length) continue;
    if (s.kind === 'violation') for (const n of nodes) { const k = sizeOf(s.rule, n.note); tally[k] = (tally[k] ?? 0) + 1; }
    const same = page.issues.find((i) => i.rule === s.rule && i.kind === s.kind);
    if (same) same.nodes.push(...nodes);
    else page.issues.push({ ...s, nodes });
  }
  page.stats.sizes = tally;
}

/** <a href> links in the HTML as sent by the server, that the checked page no longer has. */
function rawLinks(html: string, pageUrl: string, have: LinkInfo[]): LinkInfo[] {
  const known = new Set(have.filter((l) => l.type === 'a').map((l) => stripHash(l.href)));
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let base = pageUrl;
  try {
    base = new URL(doc.querySelector('base[href]')?.getAttribute('href') ?? pageUrl, pageUrl).href;
  } catch {
    /* keep page url */
  }
  const out: LinkInfo[] = [];
  for (const a of doc.querySelectorAll('a[href]')) {
    let u: URL;
    try {
      u = new URL(a.getAttribute('href')!.trim(), base);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol)) continue;
    u.hash = '';
    if (known.has(u.href)) continue;
    known.add(u.href);
    const open = a.outerHTML.slice(0, a.outerHTML.indexOf('>') + 1);
    out.push({ href: u.href, text: (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80), selector: `a[href="${a.getAttribute('href')!.slice(0, 120)}"]`, html: open.slice(0, 160), type: 'a' });
    if (out.length >= 500) break;
  }
  return out;
}

function scanInFrame(
  html: string,
  pageUrl: string,
  settings: ScanSettings,
  host: HTMLElement,
  inlineCss?: (href: string) => string | null,
  keyboard = false,
  phoneDeep = false,
  part: Part = 'main',
): Promise<PageResult> {
  const id = newId();
  // Each frame has its own place on the scan screen: the wide screen, and the phone next to it.
  host = host.querySelector<HTMLElement>(part === 'sizes' ? '.preview-screen.phone' : '.preview-screen.desktop') ?? host;
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('title', 'Page being scanned');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  // Starts see-through, so the last page stays on screen until this one has drawn.
  frame.className = 'scan-frame loading';
  const show = () => {
    frame.classList.remove('loading');
    for (const old of host.querySelectorAll('.scan-frame.old')) old.remove();
  };
  const setWidth = (w: number | null) => {
    if (part !== 'sizes') return;
    const width = w ?? PHONE.width;
    frame.style.width = width + 'px';
    frame.style.height = heightFor(width) + 'px';
  };
  // The phone frame of a page that gets the full checks starts wide and goes through the
  // other sizes first. It stays see-through until it is at the phone width.
  const startsWide = part === 'sizes' && phoneDeep;
  setWidth(startsWide ? DESKTOP.width : PHONE.width);
  // The wide screen is shown once its checks are done. While it is checked the page is changed
  // for a moment (hidden menus and pop-ups are shown, folded sections opened), and a visitor on
  // a wide screen never sees it like that: the phone menu would flash up on every page.
  if (part === 'sizes' && !startsWide) frame.addEventListener('load', show, { once: true });
  frame.srcdoc = prepareHtml(html, pageUrl, settings, id, inlineCss, keyboard, phoneDeep, part);
  return new Promise<PageResult>((resolve) => {
    const started = Date.now();
    const hadFocus = document.activeElement as HTMLElement | null;
    const done = (r: PageResult) => {
      if (document.activeElement === frame) hadFocus?.focus?.({ preventScroll: true });
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      // A page that is almost empty without its scripts is looked at again with them on: show that look instead.
      if (part === 'main' && !r.error && !(r.needsScripts && !settings.runScripts)) show();
      // Keep it on screen until the next page draws (or for 15 seconds at most).
      frame.classList.add('old');
      setTimeout(() => frame.remove(), 15000);
      resolve(r);
    };
    const fail = (error: string): PageResult => ({
      url: pageUrl, title: '', scannedAt: new Date().toISOString(), error, issues: [], links: [],
      stats: { elements: 0, images: 0, links: 0, forms: 0, durationMs: Date.now() - started },
    });
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.data?.id !== id) return;
      // The checker asks for a phone-size page (320px) and later for the normal width back.
      if (e.data.type === 'sitescan:resize') {
        const w = Number(e.data.width);
        if (part === 'sizes') {
          setWidth(w >= 200 && w <= 2000 ? w : null);
          if (w === PHONE.width) show();
        } else frame.style.width = w >= 200 && w <= 2000 ? w + 'px' : '';
        frame.contentWindow?.postMessage({ type: 'sitescan:resized', id }, '*');
        return;
      }
      if (e.data.type !== 'sitescan:page') return;
      if (e.data.error) done(fail('Checker error: ' + e.data.error));
      else done({ ...(e.data.result as PageResult), url: pageUrl });
    };
    const timer = setTimeout(() => done(fail('The page took too long to check (60 seconds).')), 60000);
    window.addEventListener('message', onMsg);
    host.appendChild(frame);
  });
}

// ---------- fetching ----------

async function fetchPage(url: string, proxy: string): Promise<{ text: string; status: number; finalUrl: string; html: boolean; bytes: number; ms: number }> {
  let res: Response;
  const asked = performance.now();
  try {
    res = await fetch(proxy ? proxy + encodeURIComponent(url) : url, { redirect: 'follow', credentials: 'omit' });
  } catch {
    throw new BlockedError(url);
  }
  const type = res.headers.get('content-type') || '';
  const text = /html|xml|text\/plain/i.test(type) || !type ? await res.text() : '';
  return { text, status: res.status, finalUrl: proxy ? url : res.url || url, html: /html/i.test(type) || (!type && /<html|<body|<!doctype/i.test(text)), bytes: text.length, ms: performance.now() - asked };
}

async function pool<T>(items: T[], size: number, fn: (t: T) => Promise<void>, signal?: AbortSignal) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (queue.length && !signal?.aborted) await fn(queue.shift()!);
    }),
  );
}

function stripHash(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.href;
  } catch {
    return u;
  }
}

/** Link check from the browser: full answers for this site, "reachable or not" for other sites. */
async function checkLinks(report: Report, known: Map<string, number>, proxy: string, progress: (d: number, t: number) => void, signal?: AbortSignal) {
  const origin = new URL(report.source.target).origin;
  const all = new Map<string, LinkInfo>();
  for (const p of report.pages) for (const l of p.links) all.set(stripHash(l.href), l);
  const urls = [...all.keys()].filter((u) => !known.has(u)).slice(0, 400);
  let done = 0;
  const status = report.linkStatus!;
  for (const [u, s] of known) status[u] = { status: s };
  await pool(
    urls,
    6,
    async (u) => {
      const same = (() => { try { return new URL(u).origin === origin; } catch { return false; } })();
      try {
        if (same || proxy) {
          const r = await fetch(proxy ? proxy + encodeURIComponent(u) : u, { method: proxy ? 'GET' : 'HEAD', redirect: 'follow', credentials: 'omit' });
          let st = r.status;
          if (st === 405 || st === 501) st = (await fetch(u, { redirect: 'follow', credentials: 'omit' })).status;
          status[u] = { status: st };
        } else {
          await fetch(u, { mode: 'no-cors', redirect: 'follow', credentials: 'omit' });
          // Reachable; the browser hides the exact status of other sites.
        }
      } catch {
        status[u] = { status: 0, note: same ? 'request failed' : 'site did not answer' };
      }
      progress(++done, urls.length);
    },
    signal,
  );
}

/** Downloads this site's style sheet files used by a page (each once per scan) for the CSS checks. */
async function sameSiteSheets(html: string, pageUrl: string, done: Set<string>, proxy: string): Promise<Sheet[]> {
  const out: Sheet[] = [];
  for (const m of html.matchAll(/<link[^>]*>/gi)) {
    if (!/rel=["']?[^"'>]*stylesheet/i.test(m[0])) continue;
    const href = /href=["']?([^"' >]+)/i.exec(m[0])?.[1]?.replace(/&amp;/g, '&');
    if (!href) continue;
    let abs: string;
    try { abs = new URL(href, pageUrl).href; } catch { continue; }
    if (new URL(abs).origin !== new URL(pageUrl).origin || done.has(abs) || done.size > 200) continue;
    done.add(abs);
    try {
      const r = await fetch(proxy ? proxy + encodeURIComponent(abs) : abs, { credentials: 'omit' });
      if (r.ok) out.push({ href: abs, text: await r.text() });
    } catch {
      /* the browser may not be allowed to read it */
    }
  }
  return out;
}

// ---------- scan modes ----------

export async function scanUrl(start: string, settings: ScanSettings, host: HTMLElement, onProgress: Progress, signal: AbortSignal, proxy = ''): Promise<Report> {
  const startUrl = new URL(start).href;
  const report = makeReport('url', startUrl, settings);
  const origin = new URL(startUrl).origin;
  const queue = [startUrl];
  const pageKey = (u: string) => stripHash(u).replace(/\/index\.html?$/i, '/');
  const seen = new Set(queue.map(pageKey));
  const known = new Map<string, number>();
  const checkedSheets = new Set<string>();
  const kb = new KeyboardPlan(settings);
  const phonePlan = new PhonePlan();
  const scriptsPlan = new ScriptsPlan(settings);
  const log: ScanProgress['log'] = [];
  while (queue.length && report.pages.length < pageLimit(settings) && !signal.aborted) {
    const url = queue.shift()!;
    onProgress({ phase: 'pages', done: report.pages.length, total: Math.min(pageLimit(settings), report.pages.length + queue.length + 1), current: url, log });
    let fetched;
    try {
      fetched = await fetchPage(url, proxy);
    } catch (e) {
      if (report.pages.length === 0 && e instanceof BlockedError) throw e;
      known.set(stripHash(url), 0);
      continue;
    }
    known.set(stripHash(url), fetched.status);
    if (!fetched.html) continue;
    if (fetched.status >= 400) {
      if (report.pages.length === 0) {
        report.pages.push({ url, title: '', scannedAt: new Date().toISOString(), status: fetched.status, error: `The server answered HTTP ${fetched.status}.`, issues: [], links: [], stats: { elements: 0, images: 0, links: 0, forms: 0 } });
        log.push({ url, issues: 0, error: `HTTP ${fetched.status}` });
      }
      continue;
    }
    const page = await scanHtml(fetched.text, fetched.finalUrl, settings, host, undefined, await sameSiteSheets(fetched.text, fetched.finalUrl, checkedSheets, proxy), kb, phonePlan, scriptsPlan);
    page.status = fetched.status;
    page.stats.bytes = fetched.bytes;
    noteDownloadTime(page, fetched.ms, settings.categories);
    report.pages.push(page);
    log.push({ url, issues: page.issues.filter((i) => i.kind === 'violation').length, error: page.error });
    for (const l of page.links) {
      if (l.type !== 'a') continue;
      const u = stripHash(l.href);
      if (seen.has(pageKey(u)) || NON_PAGE.test(new URL(u).pathname)) continue;
      if (new URL(u).origin !== origin) continue;
      seen.add(pageKey(u));
      queue.push(u);
    }
  }
  if (settings.checkLinks && !signal.aborted && settings.categories.includes('links')) {
    await checkLinks(report, known, proxy, (d, t) => onProgress({ phase: 'links', done: d, total: t, log }), signal);
    report.notes!.push('From the browser, links to other sites can only be checked for "does the site answer", not for 404 errors. The command-line scanner checks them fully.');
  }
  if (signal.aborted) report.notes!.push('The scan was stopped early.');
  if (queue.length && report.pages.length >= pageLimit(settings)) report.notes!.push(`Stopped at the page limit (${settings.maxPages}). ${queue.length} more pages were found but not scanned.`);
  onProgress({ phase: 'done', done: report.pages.length, total: report.pages.length, log });
  return finalizeReport(report);
}

export async function scanPasted(html: string, baseUrl: string, settings: ScanSettings, host: HTMLElement, onProgress: Progress): Promise<Report> {
  const url = baseUrl.trim() ? new URL(baseUrl.trim()).href : VIRTUAL_ORIGIN + '/pasted-page.html';
  const report = makeReport('paste', url, { ...settings, maxPages: 1 });
  onProgress({ phase: 'pages', done: 0, total: 1, current: url, log: [] });
  const page = await scanHtml(html, url, settings, host);
  report.pages.push(page);
  onProgress({ phase: 'done', done: 1, total: 1, log: [{ url, issues: page.issues.length }] });
  return finalizeReport(report);
}

export interface SiteFile {
  path: string; // e.g. "about/index.html"
  file: File;
}

export async function scanFiles(files: SiteFile[], label: string, settings: ScanSettings, host: HTMLElement, onProgress: Progress, signal: AbortSignal): Promise<Report> {
  const byPath = new Map(files.map((f) => [f.path.replace(/\\/g, '/').toLowerCase(), f]));
  const pages = files.filter((f) => /\.html?$/i.test(f.path)).sort((a, b) => depth(a.path) - depth(b.path) || a.path.localeCompare(b.path));
  const report = makeReport('files', VIRTUAL_ORIGIN + '/', settings);
  report.source.target = VIRTUAL_ORIGIN + '/';
  report.notes!.push(`Scanned from uploaded files: ${label}. Page addresses start with ${VIRTUAL_ORIGIN}/ (stands for your site).`);
  const cssCache = new Map<string, string>();
  for (const f of files) if (/\.css$/i.test(f.path)) cssCache.set(f.path.toLowerCase(), await f.file.text());
  const lookup = (href: string): SiteFile | undefined => {
    let u: URL;
    try { u = new URL(href); } catch { return undefined; }
    if (u.origin !== VIRTUAL_ORIGIN) return undefined;
    let p = decodeURIComponent(u.pathname).replace(/^\/+/, '').toLowerCase();
    return byPath.get(p) ?? byPath.get((p = p.replace(/\/$/, '')) + '/index.html') ?? byPath.get(p + '.html') ?? (p === '' ? byPath.get('index.html') : undefined);
  };
  const inlineCss = (href: string) => {
    const f = lookup(href);
    return f ? cssCache.get(f.path.toLowerCase()) ?? null : null;
  };
  const log: ScanProgress['log'] = [];
  const checkedSheets = new Set<string>();
  const kb = new KeyboardPlan(settings);
  const phonePlan = new PhonePlan();
  const limit = Math.min(pages.length, pageLimit(settings));
  for (let i = 0; i < limit && !signal.aborted; i++) {
    const f = pages[i];
    const url = VIRTUAL_ORIGIN + '/' + f.path.split('/').map(encodeURIComponent).join('/');
    onProgress({ phase: 'pages', done: i, total: limit, current: f.path, log });
    const html = await f.file.text();
    const sheets: Sheet[] = [];
    for (const m of html.matchAll(/<link\b[^>]*rel=["']?stylesheet[^>]*>/gi)) {
      const href = /href=["']?([^"' >]+)/i.exec(m[0])?.[1];
      if (!href) continue;
      let abs: string;
      try { abs = new URL(href, url).href; } catch { continue; }
      const sf = lookup(abs);
      if (!sf || checkedSheets.has(sf.path)) continue;
      checkedSheets.add(sf.path);
      sheets.push({ href: sf.path, text: cssCache.get(sf.path.toLowerCase()) ?? '' });
    }
    const page = await scanHtml(html, url, settings, host, inlineCss, sheets, kb, phonePlan);
    page.stats.bytes = f.file.size;
    report.pages.push(page);
    log.push({ url: f.path, issues: page.issues.filter((x) => x.kind === 'violation').length, error: page.error });
  }
  if (pages.length > limit) report.notes!.push(`Stopped at the page limit (${limit}). ${pages.length - limit} more pages were in the upload.`);
  if (settings.checkLinks && settings.categories.includes('links')) {
    const status = report.linkStatus!;
    const external: string[] = [];
    for (const p of report.pages)
      for (const l of p.links) {
        const u = stripHash(l.href);
        if (u.startsWith(VIRTUAL_ORIGIN)) status[u] = lookup(u) ? { status: 200 } : { status: 404, note: 'file not in the upload' };
        else external.push(u);
      }
    const ext = [...new Set(external)].slice(0, 300);
    let d = 0;
    await pool(ext, 6, async (u) => {
      try { await fetch(u, { mode: 'no-cors', credentials: 'omit' }); } catch { status[u] = { status: 0, note: 'site did not answer' }; }
      onProgress({ phase: 'links', done: ++d, total: ext.length, log });
    }, signal);
  }
  onProgress({ phase: 'done', done: report.pages.length, total: report.pages.length, log });
  return finalizeReport(report);
}

function depth(p: string) {
  return p.split('/').length + (/index\.html?$/i.test(p) ? -0.5 : 0);
}

/** Turns a folder upload into site-relative paths (drops the shared top folder). */
export function toSiteFiles(list: File[]): SiteFile[] {
  const paths = list.map((f) => ((f as File & { webkitRelativePath?: string }).webkitRelativePath || (f as File & { _path?: string })._path || f.name).replace(/\\/g, '/'));
  const first = paths[0]?.split('/')[0];
  const shared = paths.length > 0 && paths.every((p) => p.includes('/') && p.split('/')[0] === first);
  return list.map((file, i) => ({ file, path: shared ? paths[i].split('/').slice(1).join('/') : paths[i] }));
}
