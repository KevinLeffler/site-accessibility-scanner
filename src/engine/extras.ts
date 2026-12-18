// More checks that run inside the scanned page: table structure, words added by
// CSS, links told apart by colour only, keyboard focus, readability, and the
// words used for the spelling check (the dictionary itself lives in the app).

import type { IssueNode } from '../shared/types';

type Add = (rule: string, ns: IssueNode[], kind?: 'violation' | 'review') => void;
type Nodes = (els: Iterable<Element>, note?: (el: Element) => string | undefined) => IssueNode[];

// ---------- animations ----------

/**
 * Jumps every animation and transition that plays a set number of times to its end, so the
 * page is read as it looks once it has settled (see settle in index.ts). Animations that
 * never end are left running.
 */
export function finishAnimations(scope: Document | Element): void {
  if (typeof scope.getAnimations !== 'function') return;
  let list: Animation[] = [];
  try {
    list = scope instanceof Document ? scope.getAnimations() : scope.getAnimations({ subtree: false });
  } catch {
    return;
  }
  for (const a of list) {
    try {
      if (a.playState === 'finished') continue;
      const t = a.effect?.getComputedTiming();
      if (!t || t.iterations === Infinity || t.endTime === Infinity) continue;
      a.finish();
    } catch {
      /* an animation that cannot be finished is left as it is */
    }
  }
}

// ---------- colours ----------

type RGBA = [number, number, number, number];

export function parseColor(c: string): RGBA | null {
  const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(c);
  if (!m) return null;
  let a = m[4] == null ? 1 : parseFloat(m[4]);
  if (m[4]?.endsWith('%')) a /= 100;
  return [+m[1], +m[2], +m[3], a];
}

function luminance([r, g, b]: RGBA): number {
  const f = (v: number) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: RGBA, b: RGBA): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The colour actually behind an element (first ancestor with a solid background; white if none). */
function backgroundOf(el: Element): RGBA {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const c = parseColor(getComputedStyle(cur).backgroundColor);
    if (c && c[3] > 0.5) return c;
  }
  return [255, 255, 255, 1];
}

let probe: HTMLElement | null = null;
/** Turns any CSS colour (names, hex, var(--x)) into rgb() the way the page would. */
function normColor(value: string): string {
  if (!probe) {
    probe = document.createElement('span');
    probe.style.display = 'none';
    (document.body ?? document.documentElement).appendChild(probe);
  }
  probe.style.color = '';
  probe.style.color = value;
  return probe.style.color ? getComputedStyle(probe).color : '';
}

const BLOCK = /^(block|list-item|table-cell|flex|grid|table|flow-root)$/;

function blockOf(el: Element): Element {
  for (let cur = el.parentElement; cur; cur = cur.parentElement) if (BLOCK.test(getComputedStyle(cur).display)) return cur;
  return document.body;
}

/** Display values that keep a box inside the line of text around it. */
const IN_LINE = /^(inline|contents)$/;
/** Things that are not ordinary text, even when they sit in the same line as a link. */
const NOT_TEXT = 'a[href], button, [role=link], [role=button], input, select, textarea, label, [aria-hidden="true"], script, style, noscript, template, svg';

/**
 * Is this link inside a run of ordinary text (WCAG 1.4.1, "a link in a sentence")? It is when
 * the line it sits in also holds words of the same block that are not a link: "Read our
 * <a>returns policy</a> first." A link that stands on its own is not, even when other things
 * are near it: a product card's title link next to a price, a list of links, a link that is a
 * flex or grid item, or a link next to badges and buttons.
 */
export function inRunningText(a: Element): boolean {
  if (!/^inline/.test(getComputedStyle(a).display)) return false; // a block, or a flex / grid item
  let box: Element | null = a.parentElement;
  while (box && IN_LINE.test(getComputedStyle(box).display)) box = box.parentElement;
  if (!box) return false;
  let text = '';
  const walk = (n: Node) => {
    for (const c of n.childNodes) {
      if (text.length > 400) return;
      if (c.nodeType === 3) text += c.textContent;
      else if (c.nodeType === 1) {
        const el = c as Element;
        if (el === a || el.contains(a)) {
          if (el !== a) walk(el);
          else text += ' ';
          continue;
        }
        if (el.matches(NOT_TEXT)) continue;
        // Its own box (a badge, a price tag set to inline-block, a block) is not the same line of text.
        if (!IN_LINE.test(getComputedStyle(el).display)) continue;
        walk(el);
      }
    }
  };
  walk(box);
  const words = text.match(/\p{L}{2,}/gu) ?? [];
  return words.length >= 2 && text.replace(/\s+/g, '').length >= 8;
}

// ---------- style rules (focus and hover cues) ----------

interface FocusRule {
  sel: string;
  st: CSSStyleDeclaration;
}

function styleRules(): CSSStyleRule[] {
  const out: CSSStyleRule[] = [];
  const walk = (rules: CSSRuleList) => {
    for (const r of rules) {
      if (r instanceof CSSStyleRule) out.push(r);
      if ('cssRules' in r && (r as CSSGroupingRule).cssRules) {
        // @media / @supports only count when they apply now.
        if (r instanceof CSSMediaRule && !matchMedia(r.conditionText || r.media.mediaText).matches) continue;
        walk((r as CSSGroupingRule).cssRules);
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      if (sheet.media.mediaText && !matchMedia(sheet.media.mediaText).matches) continue;
      walk(sheet.cssRules);
    } catch {
      /* a style sheet from another site that the browser will not let us read */
    }
  }
  return out;
}

function stateRules(all: CSSStyleRule[], re: RegExp): FocusRule[] {
  const out: FocusRule[] = [];
  for (const r of all) {
    if (!re.test(r.selectorText)) continue;
    for (const part of r.selectorText.split(/,(?![^(]*\))/)) {
      if (!re.test(part)) continue;
      const sel = part.replace(new RegExp(re.source, 'g'), '').trim() || '*';
      out.push({ sel, st: r.style });
    }
  }
  return out;
}

const matches = (el: Element, sel: string) => {
  try {
    return el.matches(sel);
  } catch {
    return false;
  }
};

/**
 * True when one of the page's :focus / :focus-visible / :focus-within rules that MOVES or
 * SHOWS things (position, size, clip, opacity...) could apply to the element. Rules that
 * only change colour or outline do not count.
 */
export function focusRuleMatcher(all = styleRules()): (el: Element) => boolean {
  const reveals = (r: FocusRule) => ['position', 'left', 'top', 'right', 'bottom', 'inset', 'clip', 'clip-path', 'transform', 'translate', 'width', 'height', 'max-height', 'opacity', 'visibility', 'display', 'margin', 'margin-left', 'margin-top', 'overflow', 'z-index'].some((p) => r.st.getPropertyValue(p) !== '');
  const own = stateRules(all, /:focus(-visible)?(?!-within)/).filter(reveals);
  const within = stateRules(all, /:focus-within/).filter(reveals);
  return (el) => own.some((r) => matches(el, r.sel)) || within.some((r) => { for (let a: Element | null = el; a; a = a.parentElement) if (matches(a, r.sel)) return true; return false; });
}

const FOCUSABLE = 'a[href], button, input:not([type=hidden]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard focus (WCAG 2.4.7). Works out, for each control, what the page's
 * :focus / :focus-visible rules do to it: is the outline removed with nothing
 * else changing, or is the outline the same colour as what is behind it?
 */
export function focusProblems(isVisible: (el: Element) => boolean, all = styleRules()): { el: Element; note: string }[] {
  const rules = stateRules(all, /:focus(-visible)?(?!-within)/);
  if (!rules.length) return [];
  const out: { el: Element; note: string }[] = [];
  const controls = [...document.querySelectorAll(FOCUSABLE)].filter(isVisible).slice(0, 400);
  for (const el of controls) {
    const mine = rules.filter((r) => matches(el, r.sel));
    if (!mine.length) continue;
    const cs = getComputedStyle(el);
    let off = false;
    let outlineColor = '';
    let cue = false;
    for (const { st } of mine) {
      const ow = st.outlineWidth;
      const os = st.outlineStyle;
      if (os === 'none' || os === 'hidden' || ow === '0px' || ow === '0') off = true;
      else if (os || (ow && ow !== '0px')) off = false;
      if (st.outlineColor) {
        // currentcolor / initial mean the text colour; inherit means the parent's (its text colour by default).
        const v = st.outlineColor.trim().toLowerCase();
        outlineColor = v === 'currentcolor' || v === 'initial' || v === 'invert' ? cs.color : v === 'inherit' || v === 'unset' ? getComputedStyle(el.parentElement ?? el).color : st.outlineColor;
      }
      const changed = (prop: string, now: string) => {
        const v = st.getPropertyValue(prop);
        return !!v && normColor(v) !== '' && normColor(v) !== now;
      };
      if (st.boxShadow && st.boxShadow !== 'none') cue = true;
      if (changed('background-color', cs.backgroundColor) || changed('color', cs.color)) cue = true;
      if (/underline/.test(st.textDecorationLine || st.textDecoration || '') && !/underline/.test(cs.textDecorationLine)) cue = true;
      for (const side of ['top', 'right', 'bottom', 'left']) if (changed(`border-${side}-color`, cs.getPropertyValue(`border-${side}-color`)) && parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0) cue = true;
    }
    if (off && !cue) {
      out.push({ el, note: 'A style rule removes the focus outline and nothing else changes' });
      continue;
    }
    if (!off && outlineColor) {
      const oc = parseColor(normColor(outlineColor));
      if (oc && (oc[3] < 0.1 || contrast(oc, backgroundOf(el)) < 1.5) && !cue)
        out.push({ el, note: `The focus outline (${outlineColor}) is almost the same colour as the background behind it` });
    }
  }
  return out;
}

const FOCUS_LOOK = ['outline-style', 'outline-width', 'outline-color', 'outline-offset', 'box-shadow', 'background-color', 'background-image', 'color', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'border-top-width', 'border-bottom-width', 'text-decoration-line', 'text-decoration-color', 'opacity', 'transform', 'filter', 'font-weight', 'clip', 'clip-path'];

/**
 * Keyboard focus (WCAG 2.4.7), tested for real: gives each control focus and checks
 * whether anything about how it (or its parent, or its ::before / ::after) looks
 * changes. When nothing changes, keyboard users cannot see where they are.
 * Focus is put back where it was afterwards.
 */
/**
 * Copies every :focus / :focus-visible / :focus-within style rule so it also
 * applies to a marker attribute, right after the original rule (same
 * specificity, same place in the cascade). Then the focus look can be read
 * without real focus: a page in a background window, or in a frame of a
 * window the person is not using, never matches :focus. A copy of the
 * browser's own focus ring goes in a lowest-priority layer. Returns a
 * function that takes every copy out again, and whether any style sheet
 * could not be read.
 */
const FOCUS_MARK = 'data-sitescan-focus';
const WITHIN_MARK = 'data-sitescan-within';
function addFocusCopies(): { undo: () => void; unreadable: boolean } {
  const added: { list: CSSStyleSheet | CSSGroupingRule; rule: CSSRule }[] = [];
  let unreadable = false;
  const swap = (sel: string) =>
    sel
      .replace(/:focus-within\b/g, `[${WITHIN_MARK}]`)
      .replace(/:focus-visible\b/g, `[${FOCUS_MARK}]`)
      .replace(/:focus\b(?!-)/g, `[${FOCUS_MARK}]`);
  const walk = (list: CSSStyleSheet | CSSGroupingRule) => {
    for (let i = 0; i < list.cssRules.length; i++) {
      const r = list.cssRules[i];
      if (r instanceof CSSStyleRule && /:focus/.test(r.selectorText)) {
        try {
          list.insertRule(`${swap(r.selectorText)}{${r.style.cssText}}`, i + 1);
          added.push({ list, rule: list.cssRules[i + 1] });
          i++;
        } catch {
          /* a selector this browser will not take back */
        }
      } else if ('cssRules' in r && !(r instanceof CSSStyleRule)) {
        try {
          walk(r as CSSGroupingRule);
        } catch {
          /* nothing inside to copy */
        }
      }
    }
  };
  for (const sheet of [...document.styleSheets]) {
    try {
      walk(sheet);
    } catch {
      unreadable = true;
    }
  }
  const ua = document.createElement('style');
  ua.setAttribute('data-sitescan', '');
  ua.textContent = `@layer sitescan-browser{:where([${FOCUS_MARK}]){outline:auto 1px -webkit-focus-ring-color}}`;
  (document.head ?? document.documentElement).prepend(ua);
  return {
    unreadable,
    undo: () => {
      ua.remove();
      for (const { list, rule } of added.reverse()) {
        const i = [...list.cssRules].indexOf(rule);
        if (i >= 0) list.deleteRule(i);
      }
    },
  };
}

export function focusShowsNothing(isVisible: (el: Element) => boolean, skip: Set<Element>): { el: Element; note: string }[] {
  const look = (el: Element) => {
    // A focus look that fades in (a transition) is read at its end, not at its first frame.
    finishAnimations(el);
    if (el.parentElement) finishAnimations(el.parentElement);
    const parts: string[] = [];
    for (const [node, pseudo] of [[el, null], [el, '::before'], [el, '::after'], [el.parentElement, null]] as const) {
      if (!node) continue;
      const cs = getComputedStyle(node, pseudo);
      // With no outline style, the outline's width, colour and offset show nothing.
      const noOutline = cs.outlineStyle === 'none';
      for (const p of FOCUS_LOOK) parts.push(noOutline && p.startsWith('outline-') ? '' : cs.getPropertyValue(p));
    }
    const r = el.getBoundingClientRect();
    parts.push([r.left, r.top, r.width, r.height].map(Math.round).join(','));
    return parts.join('|');
  };
  const before = document.activeElement as HTMLElement | null;
  const out: { el: Element; note: string }[] = [];
  const controls = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)]
    .filter((el) => !skip.has(el) && el.tabIndex >= 0 && !(el as HTMLInputElement).disabled && isVisible(el))
    .slice(0, 300);
  // Marked focus: works even when the window is not in front.
  const copies = addFocusCopies();
  const marked = (el: Element) => {
    el.setAttribute(FOCUS_MARK, '');
    const within: Element[] = [];
    for (let a: Element | null = el; a; a = a.parentElement) {
      a.setAttribute(WITHIN_MARK, '');
      within.push(a);
    }
    const now = look(el);
    el.removeAttribute(FOCUS_MARK);
    for (const a of within) a.removeAttribute(WITHIN_MARK);
    return now;
  };
  // Real focus: only counts when this page really has focus.
  const real = (el: HTMLElement): string | null => {
    try {
      el.focus({ preventScroll: true });
    } catch {
      return null;
    }
    const ok = document.activeElement === el && document.hasFocus();
    const now = ok ? look(el) : null;
    el.blur();
    return now;
  };
  try {
    for (const el of controls) {
      if (out.length >= 20) break;
      const was = look(el);
      if (marked(el) !== was) continue;
      // A style sheet we could not read may hold the focus look: then only real focus can tell.
      const r = real(el);
      if (r !== null ? r !== was : copies.unreadable) continue;
      out.push({ el, note: 'Nothing about how it looks changes when it gets keyboard focus (no outline, colour or underline)' });
    }
  } finally {
    copies.undo();
    try {
      before?.focus({ preventScroll: true });
    } catch {
      /* nothing to put back */
    }
  }
  return out;
}

// ---------- the checks ----------

export function extraChecks(add: Add, nodes: Nodes, isVisible: (el: Element) => boolean, opts: { focus: boolean }): void {
  const q = <T extends Element = Element>(s: string) => [...document.querySelectorAll<T>(s)];
  const text = (el: Element) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const all = styleRules();

  // Tables with no header cells (and not marked as layout).
  add(
    'a11y-table-no-headers',
    nodes(
      q<HTMLTableElement>('table').filter((t) => {
        if (/^(presentation|none)$/i.test(t.getAttribute('role') || '') || !isVisible(t)) return false;
        if (t.querySelector('th, [role=columnheader], [role=rowheader], td[scope], td[headers]')) return false;
        const rows = [...t.rows].filter((r) => r.closest('table') === t);
        return rows.length >= 2 && Math.max(...rows.map((r) => r.cells.length)) >= 2;
      }),
      (t) => `${(t as HTMLTableElement).rows.length} rows, no <th> cells`,
    ),
  );

  // Words that only exist in the style sheet (::before / ::after content).
  const cssText: { el: Element; note: string }[] = [];
  const body = document.body ? [...document.body.querySelectorAll('*')] : [];
  for (const el of body.slice(0, 5000)) {
    if (cssText.length >= 40) break;
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|svg|path|BR)$/.test(el.tagName)) continue;
    for (const pseudo of ['::before', '::after']) {
      const c = getComputedStyle(el, pseudo).content;
      if (!c || c === 'none' || c === 'normal') continue;
      const words = [...c.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\[0-9a-f]{1,6}\s?/gi, ' ')).join(' ');
      // Letters or numbers (a price, a count, a year are content too).
      if (/[\p{L}\p{N}]{2,}/u.test(words.replace(/[-]/g, '')) && isVisible(el)) {
        cssText.push({ el, note: `${pseudo} adds "${words.trim().slice(0, 60)}"` });
        break;
      }
    }
  }
  add('a11y-css-text', nodes(cssText.map((x) => x.el), (el) => cssText.find((x) => x.el === el)?.note));

  // Links in running text that only differ by colour.
  const hoverRules = stateRules(all, /:(hover|focus)(-visible)?(?!-within)/);
  const fail: { el: Element; note: string }[] = [];
  const review: { el: Element; note: string }[] = [];
  for (const a of q<HTMLAnchorElement>('a[href]').slice(0, 1500)) {
    if (fail.length + review.length >= 40) break;
    const lt = text(a);
    if (lt.length < 2 || !isVisible(a) || a.closest('nav, [role=navigation], header, button')) continue;
    if (!inRunningText(a)) continue; // not sitting inside a sentence
    const blk = blockOf(a);
    const cs = getComputedStyle(a);
    const ps = getComputedStyle(blk);
    if (/underline|overline/.test(cs.textDecorationLine)) continue;
    if (cs.borderBottomStyle !== 'none' && parseFloat(cs.borderBottomWidth) > 0) continue;
    if (cs.boxShadow !== 'none' || Math.abs(parseInt(cs.fontWeight) - parseInt(ps.fontWeight)) >= 300) continue;
    const bg = parseColor(cs.backgroundColor);
    if (bg && bg[3] > 0.5) continue;
    if (a.querySelector('img, svg')) continue;
    const lc = parseColor(cs.color);
    const tc = parseColor(ps.color);
    if (!lc || !tc) continue;
    const ratio = contrast(lc, tc);
    const hoverCue = hoverRules.some((r) => matches(a, r.sel) && (/underline/.test(r.st.textDecorationLine || r.st.textDecoration || '') || (!!r.st.borderBottomStyle && r.st.borderBottomStyle !== 'none') || (!!r.st.boxShadow && r.st.boxShadow !== 'none')));
    const note = `Link colour vs nearby text: ${ratio.toFixed(2)}:1, no underline`;
    if (ratio < 3) fail.push({ el: a, note: note + ' (needs 3:1 against the text, or an underline)' });
    else if (!hoverCue) review.push({ el: a, note: note + '; no underline appears on hover or focus either' });
  }
  const noteOf = (list: { el: Element; note: string }[]) => (el: Element) => list.find((x) => x.el === el)?.note;
  add('a11y-link-colour-only', nodes(fail.map((x) => x.el), noteOf(fail)));
  add('a11y-link-colour-only', nodes(review.map((x) => x.el), noteOf(review)), 'review');

  // Keyboard focus.
  if (opts.focus) {
    const fp = focusProblems(isVisible, all).slice(0, 20);
    fp.push(...focusShowsNothing(isVisible, new Set(fp.map((x) => x.el))));
    add('a11y-focus-not-visible', nodes(fp.slice(0, 25).map((x) => x.el), noteOf(fp)));
  }

  // Underlined text that is not a link.
  const underlined = q('u, [style*="underline"], ins').filter((el) => !el.closest('a, button, [role=link]') && text(el).length > 0 && isVisible(el) && /underline/.test(getComputedStyle(el).textDecorationLine));
  add('use-underline-not-link', nodes(underlined.slice(0, 15)));

  // No search box.
  const hasSearch = !!document.querySelector(
    'input[type=search], [role=search], search, form[action*="search" i], input[name="s"], input[name="q"], input[name="query"], input[name="search"], input[name="keyword"], input[name="keywords"], input[placeholder*="search" i], input[aria-label*="search" i], button[aria-label*="search" i], a[href*="search" i][aria-label], [class*="search-toggle" i], [class*="search-icon" i]',
  );
  if (!hasSearch && document.body && text(document.body).length > 200) add('use-no-search', [{ selector: 'body', html: '<body>', note: 'No search box or search button found' }]);

  // Short drop-down lists.
  add(
    'use-short-select',
    nodes(
      q<HTMLSelectElement>('select:not([multiple])').filter((s) => {
        // "Please choose" / "-- Select --" style first options are prompts, not choices.
        const real = [...s.options].filter((o, i) => o.value.trim() !== '' && !o.disabled && !(i === 0 && /^\W*(please\s+)?(choose|select|pick)\b|^\W+$/i.test(o.text.trim())));
        return real.length >= 2 && real.length <= 6 && s.getClientRects().length > 0;
      }),
      (s) => `${[...(s as HTMLSelectElement).options].filter((o) => o.value.trim() !== '').length} choices`,
    ),
  );

  // Body text smaller than 16px (12pt). Under 12px is reported as an accessibility problem already.
  const smallBody: Element[] = [];
  for (const el of q('p, li, dd, blockquote, td')) {
    if (smallBody.length >= 15) break;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').trim();
    if (own.length < 40 || el.closest('nav, footer, header, figcaption, small')) continue;
    const size = parseFloat(getComputedStyle(el).fontSize);
    // The theme's normal size is a design choice; flag text made smaller on purpose, or really small text.
    const setHere = /font-size/i.test(el.getAttribute('style') || '') || (el.parentElement && parseFloat(getComputedStyle(el.parentElement).fontSize) > size + 0.5);
    if (size >= 12 && size < 15.9 && (setHere || size < 14) && isVisible(el)) smallBody.push(el);
  }
  add('use-small-body-text', nodes(smallBody, (el) => {
    const px = parseFloat(getComputedStyle(el).fontSize);
    return `${px}px (${Math.round(px * 0.75 * 100) / 100}pt)`;
  }));

  // charset on inline scripts, or not utf-8 (scripts added while the page runs count too).
  // In the app, the scripts of the page as the site sent it are marked (data-fs-sent) and checked in
  // its source code instead, even if the page's own scripts later removed them.
  add('std-script-charset', nodes(q<HTMLScriptElement>('script[charset]:not([data-fs-sent])').filter((s) => !s.hasAttribute('src') || s.getAttribute('charset')!.trim().toLowerCase() !== 'utf-8').slice(0, 10),
    (s) => (s.hasAttribute('src') ? `charset="${s.getAttribute('charset')}" (only "utf-8" is allowed)` : `Inline script with charset="${s.getAttribute('charset')}"`)));

  // Long bold / italic runs.
  // Header cells are bold by design, but a long italic note in one is still hard to read.
  const runs = (sel: string, test: (cs: CSSStyleDeclaration) => boolean, skip = 'h1, h2, h3, h4, h5, h6, th, button, label, [role=heading]') =>
    q(sel).filter((el) => {
      if (el.closest(skip)) return false;
      if (el.parentElement?.closest(sel)) return false; // count the outermost one only
      return text(el).length > 70 && test(getComputedStyle(el)) && isVisible(el);
    });
  add('use-long-bold', nodes(runs('strong, b', (cs) => parseInt(cs.fontWeight) >= 600).slice(0, 15), (el) => `${text(el).length} characters in bold`));
  add('use-long-italic', nodes(runs('em, i, cite', (cs) => cs.fontStyle !== 'normal', 'h1, h2, h3, h4, h5, h6, button, label, [role=heading]').slice(0, 15), (el) => `${text(el).length} characters in italic`));
}

// ---------- advice: roles, articles, alt text, addresses, links, choices ----------

/** The role an element has by itself (ARIA in HTML, "implicit ARIA semantics"): only the plain cases. */
function nativeRole(el: Element): string | null {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement?.tagName.toLowerCase() ?? '';
  switch (tag) {
    case 'ul': case 'ol': case 'menu': return 'list';
    case 'li': return /^(ul|ol|menu)$/.test(parent) ? 'listitem' : null;
    case 'nav': return 'navigation';
    case 'main': return 'main';
    case 'button': return 'button';
    case 'a': return el.hasAttribute('href') ? 'link' : null;
    case 'article': return 'article';
    case 'table': return 'table';
    case 'tr': return 'row';
    case 'thead': case 'tbody': case 'tfoot': return 'rowgroup';
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': return 'heading';
    case 'textarea': return 'textbox';
    case 'dialog': return 'dialog';
    case 'fieldset': case 'details': case 'optgroup': return 'group';
    case 'hr': return 'separator';
    case 'progress': return 'progressbar';
    case 'figure': return 'figure';
    case 'search': return 'search';
    case 'p': return 'paragraph';
    case 'blockquote': return 'blockquote';
    case 'dd': return 'definition';
    case 'dt': return 'term';
    case 'option': return /^(select|optgroup|datalist)$/.test(parent) ? 'option' : null;
    case 'img': return (el.getAttribute('alt') ?? '').trim() ? 'img' : null;
    case 'select': {
      const s = el as HTMLSelectElement;
      return s.multiple || s.size > 1 ? 'listbox' : 'combobox';
    }
    case 'input': {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
      const list = el.hasAttribute('list');
      if (type === 'checkbox' || type === 'radio') return type;
      if (/^(button|submit|reset|image)$/.test(type)) return 'button';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (type === 'search') return list ? 'combobox' : 'searchbox';
      if (/^(text|email|tel|url)$/.test(type)) return list ? 'combobox' : 'textbox';
      return null;
    }
  }
  return null;
}

/** Spaced dashes, bars and slashes, and a dash that joins a word to a capitalised one ("Edition-Accessories"). */
const KEYWORD_JOIN = /\s+[-\u2013\u2014|/]+\s+|\s*\|\s*|\s*\/\/\s*|(?<=[a-z\u00e0-\u00ff'\u2019])-(?=[A-Z])/g;
/** Alt text longer than this is reported (Google's image guidance asks for short, useful alt text). */
export const ALT_MAX = 150;

/**
 * Advice from public guidance: a role that repeats the element's own (ARIA in HTML), an
 * <article> with no heading (HTML standard), alt text that is very long or a run of keywords
 * and page addresses with underscores (Google Search Central), link text that is very short
 * or long, long drop-downs with no groups, and radio groups of one (usability guidelines).
 */
export function adviceChecks(add: Add, nodes: Nodes, isVisible: (el: Element) => boolean, pageUrl: string): void {
  const q = <T extends Element = Element>(s: string) => [...document.querySelectorAll<T>(s)];
  const text = (el: Element) => (el.textContent || '').replace(/\s+/g, ' ').trim();
  const noteOf = (list: Found[]) => (el: Element) => list.find((x) => x.el === el)?.note;

  const same: Found[] = [];
  for (const el of q('[role]')) {
    if (same.length >= 40) break;
    const role = (el.getAttribute('role') || '').trim().toLowerCase().split(/\s+/)[0];
    // role="list" on a list whose bullets were taken away with CSS is there on purpose: without
    // it some Safari versions stop reading the list as a list.
    if (role === 'list' && /^(UL|OL)$/.test(el.tagName) && getComputedStyle(el).listStyleType === 'none') continue;
    if (role && role === nativeRole(el)) same.push({ el, note: `role="${role}" on <${el.tagName.toLowerCase()}>, which is a ${role} already` });
  }
  add('std-role-redundant', nodes(same.map((x) => x.el), noteOf(same)), 'review');

  add('std-article-no-heading', nodes(q('article').filter((a) => !a.querySelector('h1, h2, h3, h4, h5, h6, [role=heading]')).slice(0, 40)), 'review');

  const stuffed: Found[] = [];
  for (const img of q<HTMLImageElement>('img[alt], input[type=image][alt], area[alt]')) {
    if (stuffed.length >= 40) break;
    const alt = (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
    const joins = alt.match(KEYWORD_JOIN)?.length ?? 0;
    if (joins >= 3) stuffed.push({ el: img, note: `${joins + 1} terms joined by dashes, bars or slashes: "${alt.slice(0, 100)}${alt.length > 100 ? '...' : ''}"` });
    else if (alt.length > ALT_MAX) stuffed.push({ el: img, note: `${alt.length} characters (more than ${ALT_MAX})` });
  }
  add('seo-img-alt-stuffed', nodes(stuffed.map((x) => x.el), noteOf(stuffed)));

  try {
    const u = new URL(pageUrl);
    let path = u.pathname;
    try { path = decodeURIComponent(path); } catch { /* keep as written */ }
    if (/^https?:$/.test(u.protocol) && /[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(path))
      add('seo-url-underscores', [{ selector: 'html', html: '<html>', note: `${path.slice(0, 160)}` }]);
  } catch {
    /* no address to look at */
  }

  const lengths: Found[] = [];
  for (const a of q<HTMLAnchorElement>('a[href]')) {
    if (lengths.length >= 15) break;
    const t = text(a);
    if (!t || !isVisible(a)) continue;
    if (t.length > 100) lengths.push({ el: a, note: `${t.length} characters` });
    else if (t.length < 3 && !/^\d+$/.test(t)) {
      // An icon link with a proper name (aria-label, title, a picture's alt) is fine.
      const named = [a.getAttribute('aria-label'), a.getAttribute('title'), ...[...a.querySelectorAll('img[alt]')].map((i) => i.getAttribute('alt'))]
        .concat((a.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => (id ? document.getElementById(id)?.textContent ?? '' : '')))
        .some((n) => (n || '').trim().length >= 3);
      if (!named) lengths.push({ el: a, note: `"${t}": ${t.length} character${t.length > 1 ? 's' : ''}` });
    }
  }
  add('use-link-text-length', nodes(lengths.map((x) => x.el), noteOf(lengths)));

  add('use-select-no-groups', nodes(q<HTMLSelectElement>('select').filter((s) => s.options.length > 10 && !s.querySelector('optgroup') && isVisible(s)).slice(0, 15), (s) => `${(s as HTMLSelectElement).options.length} options, no groups`), 'review');

  const groups = new Map<string, HTMLInputElement[]>();
  const forms = new Map<Element | null, number>();
  for (const r of q<HTMLInputElement>('input[type=radio][name]')) {
    const form = r.form;
    if (!forms.has(form)) forms.set(form, forms.size);
    const key = forms.get(form) + '|' + r.name;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  // A lone radio in a part that is switched off (hidden, display: none) is there for the page's
  // own scripts, not for people: nobody is shown a choice of one.
  const lone = [...groups.values()].filter((g) => g.length === 1 && g[0].getClientRects().length > 0).map((g) => g[0]);
  add('use-single-radio', nodes(lone.slice(0, 15), (r) => `The only radio button named "${(r as HTMLInputElement).name}"`));
}

// ---------- phone-size screens and zoom (WCAG 1.4.10) ----------

type Found = { el: Element; note: string };

/** Content that needs two directions to make sense is allowed to scroll sideways. */
const TWO_WAY = 'table, video, canvas, [role=toolbar], [role=grid], iframe[src*="maps" i], iframe[src*="map." i]';

/**
 * Run while the page is 320px wide (a small phone, or 1280px zoomed to 400%).
 * Finds the things that stick out past the edge and make the page scroll sideways.
 */
export function reflowProblems(isVisible: (el: Element) => boolean): Found[] {
  const root = document.documentElement;
  const body = document.body;
  if (!body) return [];
  // The site hides sideways overflow on the whole page: nothing scrolls, so there is nothing to measure.
  if (/hidden|clip/.test(getComputedStyle(root).overflowX) || /hidden|clip/.test(getComputedStyle(body).overflowX)) return [];
  const vw = root.clientWidth;
  const over = Math.max(root.scrollWidth, body.scrollWidth) - vw;
  if (!vw || over <= 4) return [];
  const out: Found[] = [];
  const els = body.querySelectorAll('*');
  // Pages written right to left (Arabic, Hebrew) spill over the left edge instead of the right.
  const rtl = getComputedStyle(root).direction === 'rtl';
  const past = (r: DOMRect) => (rtl ? -r.left : r.right - vw);
  for (let i = 0; i < els.length && i < 6000 && out.length < 10; i++) {
    const el = els[i];
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|BR|HEAD)$/.test(el.tagName)) continue;
    if (out.some((x) => x.el.contains(el))) continue; // inside something already listed
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || past(r) <= 4) continue;
    if (el.matches(TWO_WAY) || el.closest('table')) continue;
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed' || !isVisible(el)) continue;
    // Sits in a box that scrolls or clips by itself (a carousel, a code sample), or inside something
    // pinned to the screen (a slide-in menu waiting off screen): the page does not scroll for it.
    let boxed = false;
    for (let a = el.parentElement; a && a !== body; a = a.parentElement) {
      const as = getComputedStyle(a);
      if (as.position === 'fixed' || (as.overflowX !== 'visible' && past(a.getBoundingClientRect()) <= 4)) { boxed = true; break; }
    }
    if (boxed) continue;
    out.push({ el, note: `Sticks out ${Math.round(past(r))}px past the edge of a 320px-wide screen (${Math.round(r.width)}px wide)` });
  }
  if (!out.length) out.push({ el: root, note: `The page is ${Math.round(over)}px wider than a 320px-wide screen` });
  return out;
}

// ---------- wider text spacing (WCAG 1.4.12) ----------

/**
 * Widens line, letter, word and paragraph spacing to the amounts WCAG names, then looks for
 * boxes whose text no longer fits and is cut off. Boxes that already cut their content are left out.
 */
export function textSpacingProblems(isVisible: (el: Element) => boolean): Found[] {
  if (!document.body) return [];
  const cands: HTMLElement[] = [];
  const els = document.body.querySelectorAll<HTMLElement>('*');
  for (let i = 0; i < els.length && i < 6000 && cands.length < 600; i++) {
    const el = els[i];
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IMG|VIDEO|IFRAME|INPUT|SELECT|TEXTAREA)$/i.test(el.tagName)) continue;
    const cs = getComputedStyle(el);
    if (!/hidden|clip/.test(cs.overflowX + ' ' + cs.overflowY)) continue;
    if ((el.textContent || '').trim().length < 3) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 10 || !isVisible(el)) continue; // screen-reader-only helpers
    if (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1) continue; // cut off already
    cands.push(el);
  }
  if (!cands.length) return [];
  const st = document.createElement('style');
  st.textContent = '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}p{margin-bottom:2em!important}';
  (document.head ?? document.documentElement).appendChild(st);
  const out: Found[] = [];
  try {
    // Innermost first: the box that really cuts the text, not every box around it.
    for (let i = cands.length - 1; i >= 0 && out.length < 15; i--) {
      const el = cands[i];
      const down = el.scrollHeight - el.clientHeight;
      const across = el.scrollWidth - el.clientWidth;
      if (down <= 3 && across <= 3) continue;
      if (out.some((x) => el.contains(x.el))) continue;
      out.push({ el, note: `${Math.round(Math.max(down, across))}px of its content is hidden when line, letter and word spacing are widened` });
    }
  } finally {
    st.remove();
  }
  return out.reverse();
}

// ---------- moving content, players and tools from other websites ----------

// "Please wait" animations are not content. Whole words only: "download-banner" is not a loader.
const LOADER = /(^|[^a-z])(loading|loader|preloader|load|spinner|spinning|spin|skeleton|shimmer|progress|busy|waiting|wait|placeholder|pulse)($|[^a-z])/i;
// What a pause control says. "Stop" alone counts; "Bus stop timetable" and "one-stop shop" do not.
const PAUSE_WORDS = /\bpause\b|^\s*stop\s*$|\bstop\s+(the\s+)?(animations?|motion|movement|moving|video|slide\s?show|slides|carousel|slider|playing|auto-?play|rotation)\b/i;
const PAUSE_CLASS = /(^|[\s_-])(pause|playpause)($|[\s_-])/i;
const MEDIA_HOSTS = /youtube(-nocookie)?\.com\/embed|youtu\.be\/|player\.vimeo\.com|wistia\.(com|net)|loom\.com\/embed|dailymotion\.com\/embed|facebook\.com\/plugins\/video|videopress\.com|vidyard\.com|brightcove|jwplayer|jwplatform|twitch\.tv|tiktok\.com\/embed|soundcloud\.com|open\.spotify\.com\/embed|podcasts\.apple\.com|buzzsprout\.com|anchor\.fm|simplecast\.com|libsyn\.com/i;
// Frames with nothing for a visitor to use (tag managers, sign-in helpers, bot checks).
const SILENT_FRAMES = /googletagmanager\.com|doubleclick\.net|recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|accounts\.google\.com\/gsi|about:blank/i;

/** Is there a button (or link) that pauses or stops things? Judged by what it says, or a "pause" class on a button. */
function hasPauseControl(scope: ParentNode): boolean {
  return [...scope.querySelectorAll('button, [role=button], a, input[type=button]')].some((b) => {
    const says = [(b.textContent || '').trim(), b.getAttribute('aria-label') || '', b.getAttribute('title') || '', b.getAttribute('value') || ''];
    if (says.some((t) => t.length <= 60 && PAUSE_WORDS.test(t))) return true;
    return b.tagName !== 'A' && PAUSE_CLASS.test(b.getAttribute('class') || '');
  });
}

/** Does any style sheet change things for people who asked their system for less motion? */
function respectsReducedMotion(): boolean {
  const walk = (rules: CSSRuleList): boolean => {
    for (const r of rules) {
      if (r instanceof CSSMediaRule && /prefers-reduced-motion/i.test(r.conditionText || r.media.mediaText)) return true;
      if ('cssRules' in r && (r as CSSGroupingRule).cssRules && walk((r as CSSGroupingRule).cssRules)) return true;
    }
    return false;
  };
  for (const sheet of document.styleSheets) {
    try {
      if (/prefers-reduced-motion/i.test(sheet.media.mediaText) || walk(sheet.cssRules)) return true;
    } catch {
      /* a style sheet the browser will not let us read */
    }
  }
  return false;
}

/**
 * Moving content with no way to stop it (WCAG 2.2.2), players from other services whose
 * captions a person has to check, and tools from other websites that cannot be looked into.
 */
export function movingAndEmbedded(add: Add, nodes: Nodes, isVisible: (el: Element) => boolean, pageUrl: string): void {
  const q = <T extends Element = Element>(s: string) => [...document.querySelectorAll<T>(s)];
  const moving: Found[] = [];

  // Videos that start by themselves and offer no controls.
  for (const v of q<HTMLVideoElement>('video[autoplay]')) {
    if (v.hasAttribute('controls') || !isVisible(v)) continue;
    if (hasPauseControl(v.parentElement?.parentElement ?? document)) continue;
    moving.push({ el: v, note: `Video starts by itself${v.hasAttribute('loop') ? ' and loops' : ''}, with no controls and no pause button` });
  }

  // Slide shows set to change by themselves.
  // Only settings that plainly say "start by yourself": a speed setting alone does not.
  const SLIDERS = '[data-ride="carousel"], [data-bs-ride="carousel"], [data-bs-ride="true"], [data-autoplay="true"], [data-autoplay="1"], [data-auto-play="true"], [data-swiper-autoplay], [data-cycle-timeout]';
  const selfStart = /["']?auto-?play["']?\s*:\s*(true|[1-9]\d*)/i;
  const sliders = [...q(SLIDERS), ...q('[data-slick], [data-flickity]').filter((s) => selfStart.test((s.getAttribute('data-slick') || '') + ' ' + (s.getAttribute('data-flickity') || '')))];
  for (const s of sliders) {
    if (!isVisible(s) || moving.some((m) => m.el === s || m.el.contains(s) || s.contains(m.el))) continue;
    if (hasPauseControl(s)) continue;
    moving.push({ el: s, note: 'Slide show changes by itself and has no pause button' });
  }

  // Animations that never end, unless the site handles "reduce motion" or offers a pause control.
  // One that plays once and stops (a slow fade-in) is not reported, however long it takes.
  if (typeof document.getAnimations === 'function' && !respectsReducedMotion() && !hasPauseControl(document)) {
    const seen = new Set<Element>();
    for (const a of document.getAnimations()) {
      if (moving.length >= 10) break;
      const eff = a.effect as KeyframeEffect | null;
      const el = eff?.target;
      if (!el || seen.has(el) || a.playState !== 'running') continue;
      seen.add(el);
      if (eff.getComputedTiming().iterations !== Infinity) continue;
      const name = (a as CSSAnimation).animationName || 'animation';
      if (LOADER.test(name + ' ' + (el.getAttribute('class') || '') + ' ' + el.id) || el.closest('[aria-busy="true"], [role=progressbar], [role=status]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 24 || !isVisible(el)) continue;
      if (moving.some((m) => m.el.contains(el))) continue;
      moving.push({ el, note: `The "${name}" animation never stops; there is no pause button and no prefers-reduced-motion rule` });
    }
  }
  const noteOf = (list: Found[]) => (el: Element) => list.find((x) => x.el === el)?.note;
  add('a11y-motion-no-pause', nodes(moving.slice(0, 15).map((x) => x.el), noteOf(moving)));

  // Players and tools that come from other websites.
  let pageHost = '';
  try { pageHost = new URL(pageUrl).hostname.replace(/^www\./, ''); } catch { /* unknown */ }
  const media: Found[] = [];
  const tools: Found[] = [];
  for (const f of q<HTMLIFrameElement>('iframe[src], iframe[data-src], embed[src], object[data]')) {
    const src = f.getAttribute('src') || f.getAttribute('data-src') || f.getAttribute('data') || '';
    let u: URL;
    try { u = new URL(src, document.baseURI); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || SILENT_FRAMES.test(u.href)) continue;
    const host = u.hostname.replace(/^www\./, '');
    if (MEDIA_HOSTS.test(u.href)) { media.push({ el: f, note: `Player from ${host}: check captions (video) or a transcript (audio)` }); continue; }
    if (!pageHost || host === pageHost || host.endsWith('.' + pageHost) || pageHost.endsWith('.' + host)) continue; // this site's own page: checked as a page
    const w = parseFloat(f.getAttribute('width') || '') || f.getBoundingClientRect().width;
    const h = parseFloat(f.getAttribute('height') || '') || f.getBoundingClientRect().height;
    if (w < 20 || h < 20 || !isVisible(f)) continue; // tracking frames nobody sees
    const title = f.getAttribute('title')?.trim();
    tools.push({ el: f, note: `From ${host}${title ? ` ("${title.slice(0, 60)}")` : ''}: test it with the keyboard and a screen reader` });
  }
  for (const a of q<HTMLAudioElement>('audio')) if (a.hasAttribute('controls') || a.hasAttribute('autoplay')) media.push({ el: a, note: 'Audio: needs a written transcript on the page or linked next to the player' });
  add('a11y-embedded-media', nodes(media.slice(0, 15).map((x) => x.el), noteOf(media)), 'review');
  add('a11y-frame-not-checked', nodes(tools.slice(0, 15).map((x) => x.el), noteOf(tools)), 'review');
}

// ---------- parts of the page that stay hidden until something opens them ----------

/**
 * Tab panels, pop-up windows, sub-menus and folded sections that are hidden right now.
 * Visitors open them with a click, so what is inside must work too.
 */
export function hiddenParts(): Element[] {
  // hidden="until-found" keeps its box but shows nothing: it counts as hidden too.
  const hidden = (el: Element) => !(el as HTMLElement).getClientRects().length || getComputedStyle(el).visibility === 'hidden' || el.getAttribute('hidden') === 'until-found';
  const found = new Set<Element>();
  const take = (el: Element | null) => {
    if (!el || el === document.body || el === document.documentElement || !hidden(el)) return;
    if (!el.querySelector('a[href], button, input, select, textarea, img, svg, iframe, [role]')) return;
    found.add(el);
  };
  const safe = <T,>(f: () => T, or: T): T => { try { return f(); } catch { return or; } };
  for (const el of safe(() => [...document.querySelectorAll('[role=tabpanel], [role=dialog], [role=alertdialog], dialog, [role=menu], [aria-modal="true"], [popover], .modal, .tab-pane, .collapse, .accordion-collapse, .accordion-content, .accordion-panel, .offcanvas, .dropdown-menu, .sub-menu, nav ul ul, [role=navigation] ul ul')], [] as Element[])) take(el);
  // Whatever a control the visitor can see says it opens.
  for (const c of document.querySelectorAll('[aria-controls], [data-target], [data-bs-target], [popovertarget], a[href^="#"]')) {
    if (hidden(c)) continue;
    const refs = [c.getAttribute('aria-controls'), c.getAttribute('popovertarget'), c.getAttribute('data-target'), c.getAttribute('data-bs-target'), c.getAttribute('href')];
    for (const ref of refs) {
      for (const id of (ref || '').split(/\s+/)) {
        const clean = id.replace(/^#/, '');
        if (clean && /^[\w-]+$/.test(clean)) take(document.getElementById(clean));
      }
    }
  }
  // Outermost only, and not too many.
  return [...found].filter((el) => ![...found].some((o) => o !== el && o.contains(el))).slice(0, 30);
}

// ---------- words for the spelling check ----------

/**
 * The character right next to a piece of text, across the edges of inline tags (<span>, <b>,
 * <em>): "" when a block edge, a line break or nothing comes first.
 */
function edgeChar(n: Node, dir: -1 | 1): string {
  // A big first letter is often floated: the browser then calls it a block, but the word goes on.
  const inline = (el: Element) => {
    if (el.tagName === 'BR') return false;
    const cs = getComputedStyle(el);
    return /^(inline|contents)$/.test(cs.display) || (cs.float !== 'none' && (el.textContent || '').trim().length <= 2);
  };
  let cur: Node = n;
  for (let hops = 0; hops < 8; hops++) {
    const sib = dir < 0 ? cur.previousSibling : cur.nextSibling;
    if (!sib) {
      const p: Element | null = cur.parentElement;
      if (!p || !inline(p)) return '';
      cur = p;
      continue;
    }
    if (sib.nodeType === 1 && !inline(sib as Element)) return '';
    if (sib.nodeType === 1 || sib.nodeType === 3) {
      const t = (sib.textContent || '').replace(/[\u00AD\u200C\u200D]/g, '');
      if (t) return dir < 0 ? t[t.length - 1] : t[0];
    }
    cur = sib;
  }
  return '';
}

/** Lower-case words of the visible text, each with the first element it appears in. */
export function collectWords(selectorFor: (el: Element) => string, isVisible: (el: Element) => boolean): { w: string; sel: string; ctx: string }[] {
  if (!document.body || !(document.documentElement.lang || 'en').toLowerCase().startsWith('en')) return [];
  const out = new Map<string, { w: string; sel: string; ctx: string }>();
  const seenParent = new Map<Element, boolean>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n && out.size < 3000; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p) continue;
    let ok = seenParent.get(p);
    if (ok === undefined) {
      ok = !p.closest('script, style, noscript, template, code, pre, kbd, samp, var, textarea, [translate=no], [contenteditable], [lang]:not([lang^="en" i])') && isVisible(p);
      seenParent.set(p, ok);
    }
    if (!ok) continue;
    // A soft hyphen only says where a long word may break: it is not part of the word.
    const t = (n.textContent || '').replace(/[\u00AD\u200C\u200D]/g, '');
    // A word cut in two by a tag (a big first letter, one bold letter): the piece in this
    // text is not a word of its own.
    const before = /^[a-z]/i.test(t) ? edgeChar(n, -1) : '';
    const after = /[a-z]$/i.test(t) ? edgeChar(n, 1) : '';
    for (const m of t.matchAll(/(?<![\p{L}\p{N}@./_'’-])[a-z]{3,}(?:['’][a-z]+)?(?![\p{L}\p{N}@_-]|\.[a-z])/gu)) {
      const w = m[0].replace(/’/g, "'");
      const i = m.index ?? 0;
      if ((i === 0 && /[\p{L}\p{N}]/u.test(before)) || (i + m[0].length === t.length && /[\p{L}\p{N}]/u.test(after))) continue;
      if (out.has(w)) continue;
      out.set(w, { w, sel: selectorFor(p), ctx: t.slice(Math.max(0, i - 30), i + w.length + 30).replace(/\s+/g, ' ').trim() });
    }
  }
  return [...out.values()];
}
