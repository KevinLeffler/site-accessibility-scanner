// Site Accessibility Scanner engine. Built as one browser script (engine.js) that runs INSIDE
// the page being checked: in the web app's sandboxed frame, from the bookmark
// button on a live site, or from the command-line scanner.

import axe from 'axe-core';
import type { Issue, IssueNode, LinkInfo, PageResult, Report, ScanSettings } from '../shared/types';
import { DEFAULT_SETTINGS } from '../shared/types';
import { RULES } from './rules';
import { axeText } from './axeMeta';
import { adviceChecks, collectWords, extraChecks, finishAnimations, focusRuleMatcher, hiddenParts, inRunningText, movingAndEmbedded, reflowProblems, textSpacingProblems } from './extras';
import { keyboardChecks } from './keyboard';
import { labelNotInName, sameLinksDifferentPlaces } from './names';
import { clippedAway, judgeContrast } from './contrast';
import { finalizeReport, groupProblems, makeReport, overallScore, ruleIssue, scoreCategories, TOOL_NAME } from '../shared/report';
import { agentPrompt, toCsv, toMarkdown } from '../shared/markdown';

export interface EngineOptions {
  /** The real address of the page (the frame's own address is about:srcdoc). */
  pageUrl?: string;
  settings?: ScanSettings;
  /** Try keyboard focus on controls (off while the person is typing in the app). */
  focusCheck?: boolean;
  /** Run the keyboard test on this page. */
  keyboard?: boolean;
  /** On a phone-size screen, also run the full accessibility checks (not just the sideways-scroll check). */
  phoneDeep?: boolean;
  /** Asks the app to make the page this wide (null = back to normal). False when nothing can resize it. */
  resize?: (width: number | null) => Promise<boolean>;
  /**
   * The app checks a page in two frames at once. 'main': everything a wide screen shows
   * (this frame is never resized, so the view of it does not jump). 'sizes': only the checks
   * at other screen sizes. Not set: one frame does both, one after the other.
   */
  part?: 'main' | 'sizes';
  /** In the 'sizes' frame on a page that gets the full checks (phoneDeep): the other widths to look at before the phone width. */
  sizes?: number[];
  /**
   * Load every picture of the page, also the ones marked to load only when scrolled to
   * (loading="lazy"), so the browser itself says which pictures work. Set in the app's 'main' frame.
   */
  loadPictures?: boolean;
}

/** The other screen sizes (see OTHER_WIDTHS in scan/runner.ts): a small laptop and a tablet. */
const sizeName = (w: number) => (w >= 1000 ? 'small laptop' : 'tablet');

/** One run of the accessibility engine. The main run has no limits. */
interface AxePass {
  /** Only look inside these parts of the page. */
  include?: Element[];
  /** Only these rules. */
  rules?: string[];
  /** Definite failures only: no "needs manual review" results. */
  failuresOnly?: boolean;
  /** Keep this finding? */
  keep?: (rule: string, n: axe.NodeResult) => boolean;
  /** Put in front of each note, to say where the problem shows. */
  where?: string;
}

/** Width of a small phone, and of a 1280px desktop window zoomed to 400% (WCAG 1.4.10). */
const PHONE_WIDTH = 320;

// Rules that still make sense for a part of the page that was hidden a moment ago
// (names, labels, alternatives). Colour and layout rules do not: the part is shown out of place.
const HIDDEN_PART_RULES = ['image-alt', 'input-image-alt', 'area-alt', 'role-img-alt', 'svg-img-alt', 'button-name', 'link-name', 'input-button-name', 'label', 'select-name', 'aria-input-field-name', 'aria-toggle-field-name', 'aria-command-name', 'aria-dialog-name', 'frame-title', 'aria-allowed-attr', 'aria-required-attr', 'aria-valid-attr', 'aria-valid-attr-value', 'aria-roles'];

const MAX_NODES = 40;

// ---------------- helpers ----------------

function cssEscape(s: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(s) : s.replace(/[^a-zA-Z0-9_-]/g, '\\$&');
}

export function selectorFor(el: Element): string {
  if (el.id && document.querySelectorAll('#' + cssEscape(el.id)).length === 1) return '#' + cssEscape(el.id);
  const parts: string[] = [];
  let cur: Element | null = el;
  while (cur && cur.nodeType === 1 && parts.length < 5) {
    let part = cur.tagName.toLowerCase();
    if (cur.id && document.querySelectorAll('#' + cssEscape(cur.id)).length === 1) {
      parts.unshift('#' + cssEscape(cur.id));
      break;
    }
    const cls = [...cur.classList].filter((c) => /^[a-zA-Z_-][\w-]*$/.test(c) && c.length < 30).slice(0, 2);
    if (cls.length) part += '.' + cls.join('.');
    const parent: Element | null = cur.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === cur!.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
    }
    parts.unshift(part);
    if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
    cur = parent;
  }
  return parts.join(' > ');
}

export function snippet(el: Element, max = 220): string {
  const clone = el.cloneNode(false) as Element;
  // Show the original attribute names for things we disarmed in the sandbox.
  let open = clone.outerHTML.replace(/data-fs-(on\w+|http-equiv)=/g, '$1=').replace(/ type="text\/site-?scan-disabled"| data-fs-sent=""/g, '');
  const close = `</${el.tagName.toLowerCase()}>`;
  if (open.endsWith(close)) open = open.slice(0, -close.length);
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  let out = open;
  if (text && !/^(img|input|meta|link|br|hr|source|area)$/i.test(el.tagName)) out += text.slice(0, 80) + (text.length > 80 ? '...' : '') + close;
  return out.length > max ? out.slice(0, max) + '...' : out;
}

function node(el: Element, note?: string): IssueNode {
  return { selector: selectorFor(el), html: snippet(el), note };
}

function nodes(els: Iterable<Element>, note?: (el: Element) => string | undefined): IssueNode[] {
  const out: IssueNode[] = [];
  for (const el of els) {
    if (out.length >= MAX_NODES) break;
    out.push(node(el, note?.(el)));
  }
  return out;
}

function resolve(href: string | null, base: string): URL | null {
  if (href == null) return null;
  try {
    return new URL(href.trim(), base);
  } catch {
    return null;
  }
}

/**
 * Brings the page to how it looks once it has settled: web fonts loaded, and every animation
 * and transition that plays once (a fade-in, a panel that slides open) jumped to its end.
 * Without this, colours are read while text is still fading in, and come out in many shades
 * of grey that no visitor ever sees. Animations that never end are left running: they are
 * what the "moving content" check looks for.
 */
export async function settle(): Promise<void> {
  try {
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    if (fonts?.ready) await Promise.race([fonts.ready, new Promise((r) => setTimeout(r, 1500))]);
  } catch {
    /* no fonts to wait for */
  }
  finishAnimations(document);
}

function isVisible(el: Element): boolean {
  const r = (el as HTMLElement).getClientRects?.();
  if (!r || !r.length) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none';
}

// ---------------- axe-core ----------------

function axeTags(s: ScanSettings): string[] {
  // Every level always runs. The owner's target level only sets priority: problems
  // above it count as Low, so cheap AAA fixes still show up in the fix plan.
  const tags = ['wcag2a', 'wcag21a', 'wcag22a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'wcag2aaa', 'wcag21aaa', 'wcag22aaa'];
  if (s.bestPractices) tags.push('best-practice');
  return tags;
}

/** axe lists every way an element could pass; the first reasons are the useful ones. */
function shortSummary(text?: string): string | undefined {
  if (!text) return undefined;
  const lines = text.split('\n').map((l) => l.trim()).filter((l) => l && !/^Fix (any|all) of the following:?$/i.test(l));
  return lines.slice(0, /contrast/i.test(lines[0] || '') ? 1 : 2).join('; ').slice(0, 300);
}

const targetOf = (n: axe.NodeResult) => n.target.map((t) => (Array.isArray(t) ? t.join(' >>> ') : String(t))).join(' >>> ');

async function runAxe(settings: ScanSettings, pass: AxePass = {}): Promise<Issue[]> {
  const res = await axe.run(pass.include?.length ? { include: pass.include } : document, {
    runOnly: pass.rules ? { type: 'rule', values: pass.rules } : { type: 'tag', values: axeTags(settings) },
    resultTypes: pass.failuresOnly ? ['violations'] : ['violations', 'incomplete'],
    elementRef: false,
  } as axe.RunOptions);
  const out: Issue[] = [];
  const convert = (r: axe.Result, kind: 'violation' | 'review') => {
    if (pass.keep) r = { ...r, nodes: r.nodes.filter((n) => pass.keep!(r.id, n)) };
    // Only links inside a run of ordinary text: a product card's title link next to a price is not.
    if (r.id === 'link-in-text-block') r = { ...r, nodes: r.nodes.filter((n) => { const el = elementFor(n); return !el || inRunningText(el); }) };
    if (!r.nodes.length) return;
    out.push({
      ...axeText(r),
      severity: (r.impact as Issue['severity']) || 'moderate',
      kind,
      nodes: r.nodes.slice(0, MAX_NODES).map((n) => ({
        selector: targetOf(n),
        html: n.html.length > 260 ? n.html.slice(0, 260) + '...' : n.html,
        note: pass.where ? pass.where + (shortSummary(n.failureSummary) ?? '') : shortSummary(n.failureSummary),
      })),
    });
  };
  for (const r of res.violations) convert(r, 'violation');
  const iconContrast: axe.NodeResult[] = [];
  for (const r of pass.failuresOnly ? [] : res.incomplete) {
    // Frames from other sites (maps, videos) cannot be checked from here. Whether each
    // one has a title is checked on its own (frame-title), which is the part the owner controls.
    if (r.id === 'frame-tested') continue;
    if (r.id === 'color-contrast' || r.id === 'color-contrast-enhanced') {
      const level = r.id === 'color-contrast' ? 'AA' : 'AAA';
      const failed: axe.NodeResult[] = [];
      const icons: axe.NodeResult[] = [];
      const unsure: axe.NodeResult[] = [];
      for (const n of r.nodes) {
        const el = elementFor(n);
        // Text for screen readers only (cut down to one dot): nobody sees its colours.
        if (el && clippedAway(el)) continue;
        const icon = /non-text characters/i.test(n.failureSummary || '');
        const v = el && judgeContrast(el, level, icon);
        if (!v) unsure.push(n);
        else if (!v.pass) (icon ? icons : failed).push({ ...n, failureSummary: v.note });
      }
      if (failed.length) convert({ ...r, nodes: failed }, 'violation');
      if (icons.length) iconContrast.push(...icons);
      // What is left sits on pictures or gradients: a person has to look. A few examples are enough.
      // "Could not tell" is not "fails": it must not sit next to real contrast failures as High.
      if (unsure.length) convert({ ...r, impact: 'moderate', nodes: unsure.slice(0, 8) }, 'review');
      continue;
    }
    if (r.id === 'identical-links-same-purpose') {
      // Links with the same text that really go to the same place (one phone number
      // written two ways, a page with and without a trailing slash) are fine.
      r.nodes = r.nodes.filter((n) => {
        const el = elementFor(n);
        return !el || !sameDestination(el);
      });
      if (!r.nodes.length) continue;
    }
    convert(r, 'review');
  }
  if (iconContrast.length)
    out.push(ruleIssue('a11y-icon-contrast', iconContrast.slice(0, MAX_NODES).map((n) => ({
      selector: n.target.map(String).join(' >>> '),
      html: n.html.length > 260 ? n.html.slice(0, 260) + '...' : n.html,
      note: n.failureSummary,
    }))));
  return out;
}

const noteFrom = (list: { el: Element; note: string }[]) => (el: Element) => list.find((x) => x.el === el)?.note;

/** "rule|selector" of everything found so far, so a second look does not report it again. */
function foundSoFar(issues: Issue[]): Set<string> {
  return new Set(issues.flatMap((i) => i.nodes.map((n) => i.rule + '|' + n.selector)));
}

/**
 * Tab panels, pop-up windows, sub-menus and other parts that are hidden until a visitor
 * opens them. They are shown for a moment so their names, labels and picture
 * descriptions can be checked, then put back.
 */
async function checkHiddenParts(settings: ScanSettings, issues: Issue[]): Promise<Issue[]> {
  const parts = hiddenParts();
  if (!parts.length) return [];
  const MARK = 'data-sitescan-reveal';
  const undo: (() => void)[] = [];
  const show = (el: Element) => {
    if (el.hasAttribute(MARK)) return;
    el.setAttribute(MARK, '');
    undo.push(() => el.removeAttribute(MARK));
    for (const attr of ['aria-hidden', 'hidden', 'inert']) {
      if (!el.hasAttribute(attr)) continue;
      const v = el.getAttribute(attr)!;
      el.removeAttribute(attr);
      undo.push(() => el.setAttribute(attr, v));
    }
  };
  // The part itself, and any hidden box around it.
  for (const part of parts)
    for (let a: Element | null = part; a && a !== document.body; a = a.parentElement)
      if (a === part || !(a as HTMLElement).getClientRects().length) show(a);
  const st = document.createElement('style');
  st.textContent = `[${MARK}]{display:block!important;visibility:visible!important;opacity:1!important;height:auto!important;max-height:none!important;position:static!important;transform:none!important;clip:auto!important;clip-path:none!important;content-visibility:visible!important}`;
  (document.head ?? document.documentElement).appendChild(st);
  finishAnimations(document); // parts that fade or slide in as they open
  const have = foundSoFar(issues);
  try {
    return await runAxe(settings, {
      include: parts,
      rules: HIDDEN_PART_RULES,
      failuresOnly: true,
      keep: (rule, n) => !have.has(rule + '|' + targetOf(n)),
      where: 'Inside a part of the page that is hidden until it is opened. ',
    });
  } finally {
    st.remove();
    for (const f of undo.reverse()) f();
  }
}

/**
 * The page on a phone-size screen. Always: does it scroll sideways (WCAG 1.4.10)?
 * On a few pages of each layout: the full checks, for what only shows on a phone
 * (the menu button, the phone menu) and for buttons that become too small to tap.
 */
async function phoneChecks(settings: ScanSettings, opts: EngineOptions, wide: WeakSet<Element> | null, issues: Issue[]): Promise<Issue[]> {
  return widthChecks(settings, opts, PHONE_WIDTH, wide, issues);
}

/**
 * The page at another screen width. At the phone width: always the sideways-scroll check.
 * At the phone width and at the other widths (a small laptop, a tablet), on a few pages of
 * each layout: the full checks, for what only shows at that width and for what gets too small.
 */
async function widthChecks(settings: ScanSettings, opts: EngineOptions, width: number, wide: WeakSet<Element> | null, issues: Issue[]): Promise<Issue[]> {
  const out: Issue[] = [];
  const phone = width === PHONE_WIDTH;
  if (!opts.resize || !(await opts.resize(width))) return out;
  if (Math.abs(window.innerWidth - width) > 40) return out; // the page did not change size
  finishAnimations(document); // a new width can start transitions (menus sliding away)
  const where = phone ? 'On a phone-size screen (320px wide). ' : `On a ${sizeName(width)} screen (${width}px wide). `;
  const sideways = reflowProblems(isVisible);
  if (sideways.length) {
    const note = noteFrom(sideways);
    out.push(phone ? ruleIssue('a11y-reflow', nodes(sideways.map((x) => x.el), note)) : ruleIssue('compat-sideways-scroll', nodes(sideways.map((x) => x.el), (el) => where + (note(el) ?? ''))));
  }
  if (opts.phoneDeep && wide) {
    const have = foundSoFar([...issues, ...out]);
    out.push(
      ...(await runAxe(settings, {
        failuresOnly: true,
        where,
        keep: (rule, n) => {
          if (have.has(rule + '|' + targetOf(n))) return false;
          if (rule === 'target-size') return true; // things that fit a mouse can be too small for a finger
          const el = elementFor(n);
          return !!el && !wide.has(el); // only what a wide screen does not show
        },
      })),
    );
  }
  return out;
}

function elementFor(n: axe.NodeResult): Element | null {
  const t = n.target;
  if (t.length !== 1 || typeof t[0] !== 'string') return null; // inside a shadow root or frame
  try {
    return document.querySelector(t[0]);
  } catch {
    return null;
  }
}

/** Where a link really goes, so the same place written two ways compares equal. */
function destination(a: Element): string {
  const href = (a.getAttribute('href') || '').trim();
  if (/^tel:/i.test(href)) {
    const d = href.replace(/\D/g, '');
    return 'tel:' + (d.length === 11 && d.startsWith('1') ? d.slice(1) : d);
  }
  if (/^mailto:/i.test(href)) return href.toLowerCase().split('?')[0];
  try {
    const u = new URL(href, document.baseURI);
    return (u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') + u.search).toLowerCase();
  } catch {
    return href;
  }
}

function sameDestination(el: Element): boolean {
  const name = (el.textContent || '').trim().toLowerCase();
  const twins = [...document.querySelectorAll('a[href]')].filter((a) => (a.textContent || '').trim().toLowerCase() === name);
  return new Set(twins.map(destination)).size <= 1;
}

// ---------------- Site Accessibility Scanner's own checks ----------------

const DEPRECATED = ['font', 'center', 'marquee', 'blink', 'big', 'strike', 'tt', 'frame', 'frameset', 'acronym', 'applet', 'basefont', 'dir', 'isindex', 'nobr', 'spacer'];
const GENERIC_LINK = new Set(['click here', 'here', 'click', 'read more', 'more', 'learn more', 'link', 'this link', 'more info', 'more information', 'details', 'continue', 'go', 'info', 'this', 'see more', 'click here.', 'read more...', 'more...']);
// Cookie consent tools (consent management platforms), by script address or page code.
const CONSENT_TOOLS = /cookielaw\.org|onetrust|optanon|cookiebot|cookieyes|cdn-cookieyes|osano\.com|termly\.io|iubenda|complianz|cmplz|trustarc|usercentrics|privacy-center\.org|didomi|consensu\.org|quantcast\.com\/choice|cmp\.quantcast|klaro|cookie-script\.com|cookie-law-info|cookie-notice|cookieconsent|borlabs|moove_gdpr|gdpr-cookie|cookiefirst|axeptio|tarteaucitron|civic(uk)?cookiecontrol|consentmanager\.net|shopify\.customerprivacy|customerPrivacy|consent-tracking-api|privacy-banner|__tcfapi|cookie-?banner|cookie-?consent/i;
// Google Consent Mode: tracking waits for the visitor's choice.
const CONSENT_MODE = /gtag\(\s*['"]consent['"]\s*,\s*['"]default['"]/;
const AD_TRACKERS = new Set(['Google Ads', 'Meta (Facebook) Pixel', 'Microsoft Ads', 'X (Twitter) Ads', 'LinkedIn Insight', 'TikTok Pixel', 'Pinterest Tag']);
const OPT_OUT_LINK = /do not sell|do not share|don.t sell|privacy choices|opt[\s-]?out|cookie (settings|preferences)|manage (cookies|consent)/i;

// The California privacy law, and the ways a privacy page can offer to take a request about someone's data.
const CALIFORNIA_LAW = /\bCCPA\b|\bCPRA\b|california (consumer )?privacy|california (residents?|consumers?)/i;
const REQUEST_FORM = /\b(web|online|request|contact|privacy|this|our|the|following) ?form\b|\bportal\b|privacy choices/i;
const REQUEST_LINK = /(submit|make|send|start|file) (a|an|your)( \w+){0,3} request|request (center|centre|page)|data request|delete my|access my/i;
const PHONE_NUMBER = /(\+?1[\s.-]?)?(\(\d{3}\)|\b\d{3})[\s.-]?\d{3}[\s.-]\d{4}\b|\b1?[\s.-]?8(00|33|44|55|66|77|88)[\s.-][A-Z\d][A-Z\d.-]{5,}/;

const TRACKERS: [RegExp, string][] = [
  [/google-analytics\.com|googletagmanager\.com\/gtag|gtag\/js/, 'Google Analytics'],
  [/googletagmanager\.com\/gtm/, 'Google Tag Manager'],
  [/doubleclick\.net|googlesyndication\.com|googleadservices\.com/, 'Google Ads'],
  [/connect\.facebook\.net|facebook\.com\/tr/, 'Meta (Facebook) Pixel'],
  [/hotjar\.com/, 'Hotjar'],
  [/clarity\.ms/, 'Microsoft Clarity'],
  [/bat\.bing\.com/, 'Microsoft Ads'],
  [/cdn\.segment\.com/, 'Segment'],
  [/mixpanel\.com/, 'Mixpanel'],
  [/js\.hs-scripts\.com|js\.hs-analytics\.net/, 'HubSpot'],
  [/static\.ads-twitter\.com|analytics\.twitter\.com/, 'X (Twitter) Ads'],
  [/snap\.licdn\.com/, 'LinkedIn Insight'],
  [/analytics\.tiktok\.com/, 'TikTok Pixel'],
  [/ct\.pinterest\.com|s\.pinimg\.com\/ct/, 'Pinterest Tag'],
  [/fullstory\.com/, 'FullStory'],
  [/mouseflow\.com/, 'Mouseflow'],
  [/crazyegg\.com/, 'Crazy Egg'],
  [/mc\.yandex\.ru/, 'Yandex Metrica'],
  [/klaviyo\.com/, 'Klaviyo'],
  [/sc-static\.net/, 'Snapchat Pixel'],
  [/quantserve\.com/, 'Quantcast'],
];

/** Is the page almost empty until its scripts run (scripts are switched off for the check)? */
function scriptBuilt(settings: ScanSettings): { yes: boolean; text: number; scripts: number } {
  const text = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().length;
  const scripts = document.querySelectorAll('script[src], script[type="text/sitescan-disabled"]').length;
  const yes = !settings.runScripts && text < 250 && scripts >= 3 && (!!document.querySelector('#root:empty, #app:empty, #__next, [data-reactroot], #__nuxt') || text < 80);
  return { yes, text, scripts };
}

/** Words of a field's name or id: "customer[first_name]" -> customer, first, name; "billingZip" -> billing, zip. */
function fieldWords(s: string): string[] {
  return s.replace(/e-mail/gi, 'email').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}
/** Words that name a piece of the visitor's own details (WCAG 1.3.5 input purposes). */
const PERSONAL_WORDS = new Set(['email', 'phone', 'telephone', 'tel', 'fname', 'lname', 'firstname', 'lastname', 'fullname', 'surname', 'address', 'street', 'city', 'zip', 'zipcode', 'postal', 'postcode', 'country', 'province', 'state']);
const NAME_PARTS = new Set(['first', 'last', 'full', 'given', 'family', 'middle', 'nick']);
/** Words that say the field is about something else: a filter, a price, an amount, a search, a code to type in. */
const NOT_PERSONAL = new Set(['filter', 'filters', 'facet', 'price', 'min', 'max', 'gte', 'lte', 'range', 'qty', 'quantity', 'search', 'query', 'coupon', 'discount', 'promo', 'gift', 'amount', 'sort', 'captcha', 'otp', 'product', 'variant', 'option', 'size']);

/**
 * Is this field (by its name or id) one for the visitor's own details? "Mobile" alone is not:
 * themes use it for the phone-size copy of a form ("Mobile-Filter-Price"), so it counts only
 * next to "phone", "number" or "tel", or as the whole name.
 */
function personalField(s: string): boolean {
  const w = fieldWords(s);
  if (!w.length || w.some((x) => NOT_PERSONAL.has(x))) return false;
  if (w.some((x) => PERSONAL_WORDS.has(x))) return true;
  if (w.includes('name') && (w.length === 1 || w.some((x) => NAME_PARTS.has(x)))) return true;
  if (w.includes('mobile') && (w.length === 1 || w.some((x) => /^(phone|number|no|tel)$/.test(x)))) return true;
  return false;
}

function customChecks(pageUrl: string, settings: ScanSettings, focusCheck = true): Issue[] {
  const issues: Issue[] = [];
  const doc = document;
  const base = doc.baseURI;
  const page = resolve(pageUrl, 'https://invalid.invalid/');
  const pageHost = page?.host ?? '';
  const onLocal = /^(localhost|127\.0\.0\.1|site\.invalid)(:\d+)?$/.test(pageHost);
  const add = (rule: string, ns: IssueNode[], kind?: 'violation' | 'review') => {
    if (ns.length) issues.push(ruleIssue(rule, ns, kind ? { kind } : undefined));
  };
  const q = <T extends Element = Element>(s: string) => [...doc.querySelectorAll<T>(s)];
  const head = doc.head;
  const all = q('*');

  // --- accessibility extras
  const meta = q('meta[http-equiv], meta[data-fs-http-equiv]').filter((m) =>
    /refresh/i.test(m.getAttribute('http-equiv') || m.getAttribute('data-fs-http-equiv') || ''),
  );
  add('a11y-meta-refresh', nodes(meta));

  const fields = q<HTMLInputElement>('input, textarea').filter(
    (f) => !/^(hidden|submit|button|reset|image|checkbox|radio|range|color|file)$/i.test(f.type || ''),
  );
  const labelled = (f: HTMLElement) =>
    !!(f.getAttribute('aria-label')?.trim() || f.getAttribute('aria-labelledby') || f.getAttribute('title')?.trim() || f.closest('label') ||
      (f.id && doc.querySelector(`label[for="${cssEscape(f.id)}"]`)));
  add('a11y-placeholder-only-label', nodes(fields.filter((f) => f.getAttribute('placeholder')?.trim() && !labelled(f))));

  add(
    'a11y-autocomplete-missing',
    nodes(
      fields.filter((f) => {
        if (f.hasAttribute('autocomplete') || f.type === 'search' || f.closest('[role=search]') || f.tagName === 'TEXTAREA') return false;
        if (f.type === 'email' || f.type === 'tel') return true;
        return personalField(f.name || '') || personalField(f.id || '');
      }),
    ),
  );

  const links = q<HTMLAnchorElement>('a[href]');
  add(
    'a11y-pdf-link',
    nodes(links.filter((a) => /\.pdf($|[?#])/i.test(a.getAttribute('href') || '')), (a) => (a as HTMLAnchorElement).href),
  );
  add(
      'a11y-new-window-unwarned',
      nodes(
        links.filter((a) => a.target === '_blank' &&
          !/new (tab|window)|opens|external/i.test((a.textContent || '') + ' ' + (a.getAttribute('aria-label') || '') + ' ' + (a.title || '') + ' ' + [...a.querySelectorAll('img')].map((i) => i.alt).join(' '))),
      ),
    );

  const small: Element[] = [];
  for (const el of all) {
    if (small.length >= MAX_NODES) break;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|TITLE|META|OPTION)$/.test(el.tagName)) continue;
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || '').trim().length > 1);
    if (!hasText) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    if (size && size < 12 && isVisible(el)) small.push(el);
  }
  add('a11y-small-text', nodes(small, (el) => `font-size ${getComputedStyle(el).fontSize}`));

  // --- links
  add('link-empty', nodes(links.filter((a) => { const h = a.getAttribute('href')!.trim(); return h === '' || h === '#'; })));
  add('link-javascript', nodes(links.filter((a) => /^\s*javascript:/i.test(a.getAttribute('href')!))));
  add(
    'link-local',
    nodes(
      q('a[href], img[src], script[src], link[href], iframe[src]').filter((el) => {
        const v = el.getAttribute('href') ?? el.getAttribute('src') ?? '';
        if (/^\s*file:|^\s*[a-z]:\\/i.test(v)) return true;
        return !onLocal && /^\s*https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)([:/]|$)/i.test(v);
      }),
    ),
  );

  // --- search engines
  const title = doc.title.trim();
  if (title && (title.length < 10 || title.length > 65))
    add('seo-title-length', [{ selector: 'title', html: `<title>${title.slice(0, 120)}</title>`, note: `${title.length} characters` }]);
  const desc = head?.querySelector('meta[name="description" i]');
  const descText = desc?.getAttribute('content')?.trim() ?? '';
  if (!desc || !descText) add('seo-description-missing', [{ selector: 'head', html: '<head>...</head>', note: 'No <meta name="description"> found' }]);
  else if (descText.length < 50 || descText.length > 170) add('seo-description-length', [{ ...node(desc), note: `${descText.length} characters` }]);
  // Level-1 headings: hidden ones are listed too (a slide show has one per slide), but only
  // when more than one is on the page for real. One h1 that shows next to one that is switched
  // off with display: none (the "empty basket" heading while the basket has items) is one h1:
  // no visitor and no screen reader meets the other. An h1 under a
  // smaller heading of the page itself (not the site's header or menus) is not the top one.
  const h1s: Element[] = [];
  const under = new Map<Element, Element>();
  let smaller: Element | null = null;
  for (const h of q('h1, h2, h3, h4, h5, h6')) {
    if (h.closest('template')) continue;
    if (h.tagName === 'H1') {
      h1s.push(h);
      if (smaller) under.set(h, smaller);
    } else if (!smaller && isVisible(h) && !h.closest('header, nav, aside, footer, dialog, [role=banner], [role=navigation], [role=dialog]')) smaller = h;
  }
  const h1Note = (h: Element) => {
    const parts: string[] = [];
    if (!isVisible(h)) parts.push('Hidden on the page, but still a level-1 heading');
    const s = under.get(h);
    if (s) parts.push(`Comes after the smaller heading <${s.tagName.toLowerCase()}> "${(s.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50)}"`);
    return parts.join('. ') || undefined;
  };
  const h1Shown = h1s.filter((h) => (h as HTMLElement).getClientRects().length > 0);
  if (h1Shown.length > 1) add('seo-multiple-h1', nodes(h1s, h1Note));
  else if (h1Shown.length === 1 && under.has(h1Shown[0]) && isVisible(h1Shown[0])) add('seo-multiple-h1', nodes(h1Shown, h1Note));
  if (!doc.querySelector('link[rel~="canonical" i]')) add('seo-canonical-missing', [{ selector: 'head', html: '<head>...</head>', note: 'No <link rel="canonical"> found' }]);
  add('seo-noindex', nodes(q('meta[name="robots" i], meta[name="googlebot" i]').filter((m) => /noindex/i.test(m.getAttribute('content') || ''))));
  if (!doc.querySelector('meta[property="og:title"], meta[property="og:image"]'))
    add('seo-social-tags-missing', [{ selector: 'head', html: '<head>...</head>', note: 'No og:title or og:image meta tag' }]);
  add('seo-img-alt-filename', nodes(q<HTMLImageElement>('img[alt]').filter((i) => /\.(jpe?g|png|gif|webp|svg|avif)$/i.test(i.alt.trim()) || /^(img|dsc|image|photo|screenshot|untitled)[-_ ]?\d+/i.test(i.alt.trim()))));

  // --- tables, words in CSS, colour-only links, keyboard focus (WCAG 2.4.7), readability
  extraChecks(add, nodes, isVisible, { focus: true });
  void focusCheck;

  // --- moving content with no pause, players and tools from other websites
  movingAndEmbedded(add, nodes, isVisible, pageUrl);

  // --- advice: repeated roles, articles with no heading, alt text, addresses, link text, choices
  adviceChecks(add, nodes, isVisible, pageUrl);

  // --- WCAG 3 draft: readable blocks of text
  if (settings.standard === 'wcag3') {
    const blocks = q<HTMLElement>('p, li, dd, blockquote').filter((el) => isVisible(el) && (el.textContent || '').trim().length > 120);
    const tight: Element[] = [];
    const wide: Element[] = [];
    const justified: Element[] = [];
    const caps: Element[] = [];
    for (const el of blocks.slice(0, 200)) {
      const cs = getComputedStyle(el);
      const size = parseFloat(cs.fontSize) || 16;
      const lh = cs.lineHeight === 'normal' ? size * 1.2 : parseFloat(cs.lineHeight);
      if (lh / size < 1.3) tight.push(el);
      if (el.getBoundingClientRect().width / (size * 0.5) > 110) wide.push(el);
      if (cs.textAlign === 'justify') justified.push(el);
      if (cs.textTransform === 'uppercase') caps.push(el);
    }
    const fs = (el: Element) => parseFloat(getComputedStyle(el).fontSize) || 16;
    add('wcag3-tight-lines', nodes(tight.slice(0, 10), (el) => `line-height ${getComputedStyle(el).lineHeight} at font-size ${getComputedStyle(el).fontSize}`));
    add('wcag3-long-lines', nodes(wide.slice(0, 10), (el) => `about ${Math.round(el.getBoundingClientRect().width / (fs(el) * 0.5))} characters per line`));
    add('wcag3-justified-text', nodes(justified.slice(0, 10)));
    add('wcag3-all-caps', nodes(caps.slice(0, 10)));
    const words = (doc.body?.innerText || '').split(/\s+/).filter(Boolean).length;
    if (words > 400 && !doc.querySelector('h1, h2, h3, h4, h5, h6, [role=heading]'))
      add('wcag3-no-headings', [{ selector: 'body', html: '<body>', note: `${words} words and no headings` }]);
  }

  // --- speed
  const htmlSize = doc.documentElement.outerHTML.length;
  if (htmlSize > 1_000_000) add('perf-page-heavy', [{ selector: 'html', html: '<html>', note: `${(htmlSize / 1_000_000).toFixed(1)} MB of HTML` }]);
  add('perf-render-blocking-script', nodes(q<HTMLScriptElement>('head script[src]:not([async]):not([defer]):not([type="module"])').slice(0, 10)));
  const eager = q<HTMLImageElement>('img').filter((i) => i.getAttribute('loading') !== 'lazy');
  if (eager.length > 10) add('perf-images-not-lazy', nodes(eager.slice(10, 20), () => `${eager.length} images load straight away`));

  // --- AI search & agents
  const ld = q<HTMLScriptElement>('script[type="application/ld+json" i]');
  const parsed: unknown[] = [];
  const broken: Element[] = [];
  for (const s of ld) {
    try {
      parsed.push(JSON.parse(s.textContent || ''));
    } catch {
      broken.push(s);
    }
  }
  add('ai-structured-data-invalid', nodes(broken, () => 'Not valid JSON'));
  const microdata = doc.querySelector('[itemscope][itemtype*="schema.org" i]');
  if (!ld.length && !microdata) add('ai-no-structured-data', [{ selector: 'head', html: '<head>...</head>', note: 'No JSON-LD or schema.org microdata found' }]);
  const flat: Record<string, unknown>[] = [];
  const walk = (x: unknown) => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') {
      flat.push(x as Record<string, unknown>);
      Object.values(x).forEach(walk);
    }
  };
  parsed.forEach(walk);
  const isType = (o: Record<string, unknown>, t: string) => ([] as unknown[]).concat(o['@type']).some((v) => String(v).toLowerCase() === t);
  const products = flat.filter((o) => isType(o, 'product') && !o.offers);
  if (products.length) add('ai-product-no-offer', [{ selector: 'script[type="application/ld+json"]', html: `<script type="application/ld+json">{"@type":"Product","name":${JSON.stringify(String(products[0].name ?? '').slice(0, 60))}...}`, note: 'Product without offers' }]);
  const built = scriptBuilt(settings);
  if (built.yes) add('ai-js-only-content', [{ selector: 'body', html: '<body>', note: `Only ${built.text} characters of text in the HTML; ${built.scripts} scripts build the rest` }]);
  add('ai-noai-tag', nodes(q('meta[name="robots" i], meta[name="googlebot" i]').filter((m) => /noai|noimageai|nosnippet/i.test(m.getAttribute('content') || ''))));

  // --- code standards
  if (!doc.doctype) add('std-doctype-missing', [{ selector: 'html', html: '<html>', note: 'First line should be <!DOCTYPE html>' }]);
  if (!doc.querySelector('meta[charset], meta[http-equiv="content-type" i], meta[data-fs-http-equiv="content-type" i]'))
    add('std-charset-missing', [{ selector: 'head', html: '<head>...</head>', note: 'Fine if your server sends a charset header' }]);
  add('std-deprecated-element', nodes(q(DEPRECATED.join(','))));
  add(
    'std-deprecated-attribute',
    nodes(q('[align]:not(img):not(iframe), [bgcolor], [valign], body[background], body[text], body[link], [hspace], [vspace], img[border], table[cellpadding], table[cellspacing]')),
  );
  const ids = new Map<string, Element[]>();
  for (const el of q('[id]')) ids.set(el.id, [...(ids.get(el.id) ?? []), el]);
  add('std-duplicate-id', nodes([...ids.values()].filter((l) => l.length > 1 && l[0].id.trim()).map((l) => l[1]), (el) => `id="${el.id}" is used ${ids.get(el.id)!.length} times`));
  add('std-inline-handler', nodes(all.filter((el) => [...el.attributes].some((a) => /^(data-fs-)?on[a-z]+$/.test(a.name))).slice(0, 10)));
  add('std-empty-src', nodes(q('img[src=""], script[src=""], iframe[src=""], link[rel~="stylesheet"][href=""], source[src=""]')));

  // --- browsers & phones
  if (!doc.querySelector('meta[name="viewport" i]')) add('compat-viewport-missing', [{ selector: 'head', html: '<head>...</head>', note: 'No viewport meta tag' }]);
  add('compat-plugin', nodes(q('applet, object, embed').filter((el) => /flash|shockwave|java|activex|silverlight|\.swf|\.class|clsid/i.test(el.outerHTML.slice(0, 500)))));
  if (page?.protocol === 'https:') {
    add(
      'compat-mixed-content',
      nodes(
        q('img[src], script[src], iframe[src], source[src], video[src], audio[src], embed[src], link[rel~="stylesheet"][href]').filter((el) => {
          const v = el.getAttribute('src') ?? el.getAttribute('href');
          return resolve(v, base)?.protocol === 'http:';
        }),
        (el) => 'Loads ' + (el.getAttribute('src') ?? el.getAttribute('href')),
      ),
    );
  }
  const xua = q('meta[http-equiv="X-UA-Compatible" i], meta[data-fs-http-equiv="X-UA-Compatible" i]');
  add('compat-ie-only', nodes(xua));

  // --- usability
  add(
    'use-generic-link-text',
    nodes(
      links.filter((a) => {
        const t = (a.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const label = (a.getAttribute('aria-label') || '').trim().toLowerCase();
        return GENERIC_LINK.has(t) && (!label || GENERIC_LINK.has(label)) && !a.getAttribute('aria-labelledby') && !a.getAttribute('aria-describedby');
      }),
    ),
  );
  add('use-img-no-size', nodes(q<HTMLImageElement>('img').filter((i) => !(i.hasAttribute('width') && i.hasAttribute('height')) && !/(^|;)\s*(aspect-ratio)/.test(i.getAttribute('style') || '')).slice(0, 15)));
  if (!doc.querySelector('link[rel~="icon" i]')) add('use-no-favicon', [{ selector: 'head', html: '<head>...</head>', note: 'No <link rel="icon">; browsers will try /favicon.ico' }]);

  // --- privacy & security
  if (page?.protocol === 'http:' && !onLocal) add('priv-http-page', [{ selector: 'html', html: '<html>', note: pageUrl }]);
  add(
    'priv-insecure-form',
    nodes(q<HTMLFormElement>('form').filter((f) => {
      const action = resolve(f.getAttribute('action') ?? '', base);
      const hasInputs = f.querySelector('input:not([type=hidden]):not([type=submit]):not([type=search]), textarea');
      return !!hasInputs && action?.protocol === 'http:' && !onLocal;
    })),
  );
  const scriptSrcs = q<HTMLScriptElement>('script[src], iframe[src], img[src]').map((s) => s.getAttribute('src') || '');
  const inline = q('script:not([src])').map((s) => (s.textContent || '').slice(0, 4000)).join('\n');
  const found = new Map<string, string>();
  for (const [re, name] of TRACKERS) {
    const hit = scriptSrcs.find((s) => re.test(s));
    if (hit) found.set(name, hit);
    else if (re.test(inline)) found.set(name, '(inline script)');
  }
  if (found.size) {
    const allSrcs = q<HTMLScriptElement>('script[src], link[href]').map((s) => s.getAttribute('src') || s.getAttribute('href') || '').join(' ');
    const markup = q('[id], [class]').slice(0, 3000).map((e) => e.id + ' ' + (e.getAttribute('class') || '')).join(' ');
    const consentTool = CONSENT_TOOLS.test(allSrcs) || CONSENT_TOOLS.test(inline) || CONSENT_TOOLS.test(markup);
    const trackerNodes = [...found].map(([name, src]) => ({ selector: src === '(inline script)' ? 'script' : `script[src*="${(resolve(src, base)?.host ?? src).slice(0, 40)}"]`, html: src.slice(0, 200), note: name }));
    if (!consentTool && !CONSENT_MODE.test(inline)) add('priv-no-consent', trackerNodes);
    const ads = [...found.keys()].filter((n) => AD_TRACKERS.has(n));
    if (ads.length && !links.some((a) => OPT_OUT_LINK.test((a.textContent || '') + ' ' + (a.getAttribute('aria-label') || ''))) && !q('button').some((b) => OPT_OUT_LINK.test(b.textContent || '')))
      add('priv-no-optout-link', [{ selector: 'footer', html: '<footer>', note: 'Advertising trackers: ' + ads.join(', ') }]);
  }
  const collects = found.size > 0 || q('form input:not([type=hidden]):not([type=search]):not([type=submit])').length > 0;
  const policy = links.some((a) => /privacy|datenschutz|confidentialit/i.test((a.textContent || '') + ' ' + a.getAttribute('href')));
  if (collects && !policy) add('priv-no-policy-link', [{ selector: 'body', html: '<body>', note: 'No link with "privacy" in its text or address' }]);
  // Privacy requests by email only (California, from January 1, 2027). Only on the privacy page itself,
  // and only when nothing on it looks like a form, a request link or a phone number.
  const heading = doc.title + ' ' + q('h1').map((h) => h.textContent || '').join(' ');
  if (/privacy/i.test(heading)) {
    const text = (doc.body?.innerText || '').replace(/\s+/g, ' ');
    const mail = links.find((a) => /^\s*mailto:/i.test(a.getAttribute('href')!));
    const typed = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0];
    if ((mail || typed) && CALIFORNIA_LAW.test(text)) {
      const chrome = 'header, footer, nav, [role=banner], [role=contentinfo], [role=navigation]';
      const phone = PHONE_NUMBER.test(text) || links.some((a) => /^\s*tel:/i.test(a.getAttribute('href')!));
      const form = q('form').some((f) => !!f.querySelector('textarea, select') || f.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=search])').length > 1);
      const online = links.some((a) => {
        if (/^\s*(mailto|tel):/i.test(a.getAttribute('href')!)) return false;
        const words = (a.textContent || '') + ' ' + (a.getAttribute('aria-label') || '');
        const address = a.getAttribute('href')!;
        if (REQUEST_FORM.test(words) || REQUEST_LINK.test(words) || /dsar|webform|privacy-?(request|choices|portal)|data-?request/i.test(address)) return true;
        return !a.closest(chrome) && /contact/i.test(words + ' ' + address);
      });
      // A form from a privacy tool sits in a frame the scan cannot read, so any shown frame counts as one.
      const frame = q('iframe').some((f) => isVisible(f));
      if (!phone && !form && !online && !frame && !REQUEST_FORM.test(text.replace(/[\w.+-]+@\S+/g, ' ')))
        add('priv-requests-email-only', mail ? nodes([mail]) : [{ selector: 'body', html: '<body>', note: 'Email address in the text: ' + typed }]);
    }
  }
  add(
    'priv-target-blank-opener',
    nodes(links.filter((a) => a.target === '_blank' && resolve(a.getAttribute('href'), base)?.host !== pageHost && !/noopener|noreferrer/i.test(a.rel)).slice(0, 15)),
  );

  const wcag3 = settings.standard === 'wcag3';
  return issues.filter(
    (i) =>
      settings.categories.includes(i.category) &&
      (!RULES[i.rule]?.wcag3Only || wcag3),
  );
}

/** Pictures that had not loaded yet when the links were read; looked at once more at the end of the checks. */
let slowPictures: [HTMLImageElement, LinkInfo][] = [];

/** A picture the page has loaded: the file is there. The browser may have picked another
 *  size of the same file (srcset), which differs only in the part after "?". */
function pictureShown(el: Element, u: URL): boolean {
  if (!(el instanceof HTMLImageElement) || !el.complete || !el.naturalWidth || !el.currentSrc) return false;
  const got = resolve(el.currentSrc, document.baseURI);
  return !!got && got.origin === u.origin && got.pathname === u.pathname;
}

/**
 * Pictures marked loading="lazy" only load once a visitor scrolls near them, and the ones in
 * closed menus and sliders never do while the page is checked. Here they are all asked for now.
 * The page is left as the site wrote it: the attribute is set to "eager" for a moment (that
 * starts the download) and then given its own value back, which the browser does not undo.
 * So every check that reads loading="lazy" sees the page's own value.
 */
function loadEveryPicture() {
  for (const img of document.querySelectorAll<HTMLImageElement>('img[loading]')) {
    const own = img.getAttribute('loading')!;
    if (own.trim().toLowerCase() !== 'lazy') continue;
    try {
      img.loading = 'eager';
    } finally {
      img.setAttribute('loading', own);
    }
  }
}

/** Longest wait at the end of a page's checks for pictures still on their way. */
export const PICTURE_WAIT_MS = 1500;

/** A wait for pictures stops early when none has arrived for this long (a stuck or very slow file). */
const PICTURE_STALL_MS = 500;

/**
 * Waits (PICTURE_WAIT_MS at most) while pictures the links list has not seen load yet are still
 * loading. Each one that arrives in time is one link check less, which at the gentle speed is
 * a second of the scan saved.
 */
async function waitForPictures() {
  const start = performance.now();
  const loading = () => slowPictures.filter(([el, link]) => !link.loaded && !el.complete).length;
  let left = loading();
  let moved = start;
  while (left && performance.now() - start < PICTURE_WAIT_MS && performance.now() - moved < PICTURE_STALL_MS) {
    await new Promise((r) => setTimeout(r, 50));
    const now = loading();
    if (now < left) moved = performance.now();
    left = now;
  }
}

/** Pictures still loading when the links were read often have arrived by the end of the checks. */
function lookAgainAtPictures() {
  for (const [el, link] of slowPictures) {
    if (link.loaded) continue;
    try { if (pictureShown(el, new URL(link.href))) link.loaded = true; } catch { /* keep it as not loaded */ }
  }
  slowPictures = [];
}

function collectLinks(): LinkInfo[] {
  slowPictures = [];
  const out: LinkInfo[] = [];
  const seen = new Map<string, LinkInfo>();
  // What a link is called: its words, or else its label, tooltip, or the text of its picture.
  const nameOf = (el: Element) =>
    (el.textContent?.trim() || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || el.querySelector('img[alt]')?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const shown = (el: Element, u: URL, link: LinkInfo) => {
    if (pictureShown(el, u)) return true;
    if (el instanceof HTMLImageElement && slowPictures.length < 3000) slowPictures.push([el, link]);
    return false;
  };
  const push = (el: Element, url: string | null, type: LinkInfo['type']) => {
    if (!url) return;
    const u = resolve(url, document.baseURI);
    if (!u || !/^https?:$/.test(u.protocol)) return;
    u.hash = '';
    const key = type + ' ' + u.href;
    const have = seen.get(key);
    if (have) {
      if (type === 'img' && !have.loaded && shown(el, u, have)) have.loaded = true;
      // A second link to the same address under another name ("Membership", "Cancel membership"): keep both names.
      const name = type === 'a' ? nameOf(el) : '';
      if (name && have.text.length < 200 && !have.text.split(' | ').includes(name)) have.text = have.text ? have.text + ' | ' + name : name;
      return;
    }
    const link: LinkInfo = { href: u.href, text: type === 'a' ? nameOf(el) : '', selector: selectorFor(el), html: snippet(el, 160), type };
    if (type === 'img' && shown(el, u, link)) link.loaded = true;
    seen.set(key, link);
    out.push(link);
  };
  document.querySelectorAll('a[href], area[href]').forEach((el) => push(el, el.getAttribute('href'), 'a'));
  document.querySelectorAll('img[src]').forEach((el) => push(el, el.getAttribute('src'), 'img'));
  document.querySelectorAll('script[src]').forEach((el) => push(el, el.getAttribute('src'), 'script'));
  document.querySelectorAll('link[rel~="stylesheet"][href]').forEach((el) => push(el, el.getAttribute('href'), 'css'));
  document.querySelectorAll('iframe[src]').forEach((el) => push(el, el.getAttribute('src'), 'iframe'));
  document.querySelectorAll('video[src], audio[src], source[src]').forEach((el) => push(el, el.getAttribute('src'), 'media'));
  return out.slice(0, 1500);
}

// ---------------- public API ----------------

/**
 * The 'sizes' frame: the same page, looked at only at other screen sizes. On a page that gets
 * the full checks the frame starts wide (to know what a wide screen shows), goes through the
 * other widths, and ends at the phone width. On every other page it is at the phone width
 * from the start, for the sideways-scroll check. Its findings are added to the main frame's.
 */
async function scanSizes(opts: EngineOptions): Promise<PageResult> {
  const t0 = performance.now();
  document.querySelectorAll('script[data-sitescan]').forEach((s) => s.remove());
  const settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
  const issues: Issue[] = [];
  if (settings.categories.includes('accessibility') && settings.phone !== false && opts.resize) {
    await settle();
    try {
      const wide = opts.phoneDeep ? new WeakSet<Element>([...document.querySelectorAll('body *')].filter(isVisible)) : null;
      if (wide) for (const w of opts.sizes ?? []) issues.push(...(await widthChecks(settings, opts, w, wide, issues)));
      issues.push(...(await widthChecks(settings, opts, PHONE_WIDTH, wide, issues)));
    } catch {
      /* the looks at other sizes must never lose the page's other findings */
    }
  }
  return {
    url: opts.pageUrl ?? location.href, title: document.title.trim(), scannedAt: new Date().toISOString(), issues, links: [],
    stats: { elements: 0, images: 0, links: 0, forms: 0, durationMs: Math.round(performance.now() - t0) },
  };
}

export async function scanDocument(opts: EngineOptions = {}): Promise<PageResult> {
  if (opts.part === 'sizes') return scanSizes(opts);
  if (opts.part === 'main') opts = { ...opts, resize: undefined };
  const t0 = performance.now();
  // Site Accessibility Scanner's own loader scripts must not count as part of the page.
  document.querySelectorAll('script[data-sitescan]').forEach((s) => s.remove());
  const settings = { ...DEFAULT_SETTINGS, ...(opts.settings ?? {}) };
  const pageUrl = opts.pageUrl ?? location.href;
  // First, so the pictures download while the page is checked.
  if (opts.loadPictures) loadEveryPicture();
  const issues: Issue[] = [];
  const a11y = settings.categories.includes('accessibility');
  // Folded sections open with one click, so what is inside them is part of the page:
  // open them for the checks, and fold them again at the end.
  // Sections that share a name close each other (only one may be open): drop the name for
  // the length of the check, so every one of them can be open at once.
  const named = a11y ? [...document.querySelectorAll('details[name]')].map((d) => [d, d.getAttribute('name')!] as const) : [];
  for (const [d] of named) d.removeAttribute('name');
  const folded = a11y ? [...document.querySelectorAll('details:not([open])')] : [];
  for (const d of folded) d.setAttribute('open', '');
  // Check the page as it looks once it has settled: fonts loaded, fade-ins (and the opening
  // animations of the sections just opened) at their end.
  await settle();
  const phone = a11y && settings.phone !== false && !!opts.resize;
  // What a wide screen shows, to tell apart later what only a phone shows.
  const wide = phone && opts.phoneDeep ? new WeakSet<Element>([...document.querySelectorAll('body *')].filter(isVisible)) : null;
  if (a11y) {
    try {
      issues.push(...(await runAxe(settings)));
    } catch (e) {
      issues.push({
        rule: 'scan-error', category: 'accessibility', severity: 'minor', kind: 'review',
        title: 'Accessibility engine stopped early on this page', why: String(e), fix: 'Re-scan this page; if it keeps failing, test it by hand.',
        standards: [], source: 'sitescan', nodes: [],
      });
    }
  }
  issues.push(...customChecks(pageUrl, settings, opts.focusCheck !== false));
  if (a11y) {
    // What a sighted person sees against what assistive tech reads out (names from axe-core).
    try {
      axe.setup(document);
      const mismatch = labelNotInName(isVisible);
      if (mismatch.length) issues.push(ruleIssue('a11y-label-not-in-name', nodes(mismatch.map((x) => x.el), noteFrom(mismatch))));
      const twins = sameLinksDifferentPlaces(isVisible, destination);
      if (twins.length) issues.push(ruleIssue('a11y-same-link-different-place', nodes(twins.map((x) => x.el), noteFrom(twins))));
    } catch {
      /* skip */
    } finally {
      try { axe.teardown(); } catch { /* not set up */ }
    }
  }
  let tabStops: number | undefined;
  if (opts.keyboard && settings.categories.includes('accessibility')) {
    try {
      const add = (rule: string, ns: IssueNode[], kind?: 'violation' | 'review') => {
        if (ns.length) issues.push(ruleIssue(rule, ns, kind ? { kind } : undefined));
      };
      tabStops = keyboardChecks(add, nodes, focusRuleMatcher()).stops;
    } catch {
      /* the keyboard test must never stop the rest of the page's checks */
    }
  }
  // The page's links, words and "is it empty without scripts" are read now, while the page
  // still looks the way a visitor on a normal screen sees it. The looks below change it for a moment.
  const links = collectLinks();
  const words = settings.categories.includes('usability') ? collectWords(selectorFor, isVisible) : undefined;
  const needsScripts = scriptBuilt(settings).yes || undefined;
  if (a11y) {
    // None of these extra looks may stop the rest of the page's checks.
    try {
      issues.push(...(await checkHiddenParts(settings, issues)));
    } catch {
      /* skip */
    }
    try {
      const cut = textSpacingProblems(isVisible);
      if (cut.length) issues.push(ruleIssue('a11y-text-spacing', nodes(cut.map((x) => x.el), noteFrom(cut))));
    } catch {
      /* skip */
    }
    if (phone) {
      try {
        issues.push(...(await phoneChecks(settings, opts, wide, issues)));
      } catch {
        /* skip */
      } finally {
        await opts.resize!(null).catch(() => false);
      }
    }
  }
  // axe-core's own check for links in text may have reported the same links; keep one report per link.
  const axeLinks = issues.find((i) => i.rule === 'link-in-text-block');
  if (axeLinks) {
    const key = (h: string) => h.replace(/\s+/g, '').slice(0, 60);
    const have = new Set(axeLinks.nodes.map((n) => key(n.html)));
    for (const i of issues) if (i.rule === 'a11y-link-colour-only' && i.kind === 'violation') i.nodes = i.nodes.filter((n) => !have.has(key(n.html)));
    for (let k = issues.length - 1; k >= 0; k--) if (!issues[k].nodes.length && issues[k].rule === 'a11y-link-colour-only') issues.splice(k, 1);
  }
  // axe-core's skip-link check may have reported the same broken skip link.
  const axeSkip = issues.find((i) => i.rule === 'skip-link');
  if (axeSkip) {
    const have = new Set(axeSkip.nodes.map((n) => n.html));
    for (let k = issues.length - 1; k >= 0; k--)
      if (issues[k].rule === 'kb-skip-broken') {
        issues[k].nodes = issues[k].nodes.filter((n) => !have.has(n.html));
        if (!issues[k].nodes.length) issues.splice(k, 1);
      }
  }
  const desc = document.head?.querySelector('meta[name="description" i]')?.getAttribute('content')?.trim();
  const canonical = document.querySelector('link[rel~="canonical" i]')?.getAttribute('href') ?? undefined;
  if (opts.loadPictures) await waitForPictures();
  lookAgainAtPictures();
  const result: PageResult = {
    url: pageUrl,
    title: document.title.trim(),
    scannedAt: new Date().toISOString(),
    issues,
    links,
    words,
    meta: { description: desc, canonical },
    needsScripts,
    stats: {
      elements: document.getElementsByTagName('*').length,
      images: document.images.length,
      links: document.links.length,
      forms: document.forms.length,
      durationMs: Math.round(performance.now() - t0),
      tabStops,
    },
  };
  // Fold first, then give the names back: that way no section closes another.
  for (const d of folded) d.removeAttribute('open');
  for (const [d, name] of named) d.setAttribute('name', name);
  return result;
}

/** Called inside the web app's sandboxed frame. Sends the result to the app. */
let childStarted = false;
export function childRun(id: string, opts: EngineOptions): void {
  if (childStarted) return;
  childStarted = true;
  // The app owns the frame this page sits in: ask it to change the width, and wait for its answer.
  const resize = (width: number | null) =>
    new Promise<boolean>((done) => {
      const finish = (ok: boolean) => {
        removeEventListener('message', onMsg);
        clearTimeout(timer);
        done(ok);
      };
      const onMsg = (e: MessageEvent) => {
        // A short wait lets the page (and its scripts, when they run) settle at the new width.
        if (e.source === parent && e.data?.type === 'sitescan:resized' && e.data.id === id) setTimeout(() => finish(true), opts.settings?.runScripts ? 120 : 30);
      };
      const timer = setTimeout(() => finish(false), 1500);
      addEventListener('message', onMsg);
      parent.postMessage({ type: 'sitescan:resize', id, width }, '*');
    });
  scanDocument({ ...opts, resize })
    .then((result) => parent.postMessage({ type: 'sitescan:page', id, result }, '*'))
    .catch((e) => parent.postMessage({ type: 'sitescan:page', id, error: String(e && (e as Error).message || e) }, '*'));
}

// ---------------- bookmark button (runs on a live site) ----------------

async function checkSameSiteLinks(links: LinkInfo[], onProgress: (n: number, total: number) => void): Promise<Report['linkStatus']> {
  const status: NonNullable<Report['linkStatus']> = {};
  const urls = [...new Set(links.filter((l) => { try { return new URL(l.href).origin === location.origin; } catch { return false; } }).map((l) => l.href))].slice(0, 200);
  let done = 0;
  const worker = async () => {
    while (urls.length) {
      const u = urls.shift()!;
      try {
        let r = await fetch(u, { method: 'HEAD', redirect: 'follow', credentials: 'same-origin' });
        if (r.status === 405 || r.status === 501) r = await fetch(u, { method: 'GET', redirect: 'follow', credentials: 'same-origin' });
        status[u] = { status: r.status };
      } catch {
        status[u] = { status: 0, note: 'request failed' };
      }
      onProgress(++done, done + urls.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return status;
}

function overlay(): { set: (t: string) => void; close: () => void } {
  const box = document.createElement('div');
  box.setAttribute('role', 'status');
  box.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:320px;padding:14px 16px;border-radius:12px;background:#1b2129;color:#e8edf3;font:14px/1.4 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.45);border:1px solid #2f3a47';
  box.innerHTML = '<strong style="color:#5eead4">Site Accessibility Scanner</strong><div data-t>Checking this page...</div>';
  document.body.appendChild(box);
  return {
    set: (t) => ((box.querySelector('[data-t]') as HTMLElement).textContent = t),
    close: () => box.remove(),
  };
}

export async function bookmarkletRun(win: Window | null, appUrl: string): Promise<void> {
  const ui = overlay();
  try {
    const settings = { ...DEFAULT_SETTINGS };
    const report = makeReport('bookmarklet', location.href, settings);
    const page = await scanDocument({ pageUrl: location.href, settings });
    report.pages.push(page);
    ui.set('Checking links on this site...');
    report.linkStatus = await checkSameSiteLinks(page.links, (n, t) => ui.set(`Checking links on this site... ${n}/${t}`));
    report.notes!.push('Links to other sites are not checked from the bookmark button. Use the command-line scanner for a full link check.');
    finalizeReport(report);
    if (!win || win.closed) {
      ui.set('Pop-up was blocked. Downloading the report instead: open it in Site Accessibility Scanner with "Open a report".');
      download(`site-scan-${location.host}.json`, JSON.stringify(report));
      setTimeout(ui.close, 9000);
      return;
    }
    ui.set('Sending the report to Site Accessibility Scanner...');
    const target = new URL(appUrl).origin;
    let acked = false;
    const onMsg = (e: MessageEvent) => {
      if (e.source === win && e.data?.type === 'sitescan:ack') acked = true;
    };
    window.addEventListener('message', onMsg);
    for (let i = 0; i < 60 && !acked; i++) {
      win.postMessage({ type: 'sitescan:report', report }, target);
      await new Promise((r) => setTimeout(r, 500));
    }
    window.removeEventListener('message', onMsg);
    if (acked) {
      ui.set('Done. The report is open in the Site Accessibility Scanner tab.');
      setTimeout(ui.close, 4000);
    } else {
      ui.set('Site Accessibility Scanner did not answer. Downloading the report instead.');
      download(`site-scan-${location.host}.json`, JSON.stringify(report));
      setTimeout(ui.close, 9000);
    }
  } catch (e) {
    ui.set('Site Accessibility Scanner could not finish: ' + String((e as Error)?.message || e));
    setTimeout(ui.close, 9000);
  }
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const api = { version: TOOL_NAME, scanDocument, childRun, bookmarkletRun, finalizeReport, makeReport, groupProblems, scoreCategories, overallScore, toMarkdown, toCsv, agentPrompt, rules: RULES };
(window as unknown as { SiteScanner: typeof api }).SiteScanner = api;

