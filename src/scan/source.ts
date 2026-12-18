// Checks on the page's original source code, before the browser tidies it up:
// HTML that breaks the HTML rules, and CSS (in <style> blocks and in the site's
// style sheet files) that breaks the CSS rules or needs newer browsers.
// Runs in the app, not inside the scanned page. Nothing here runs page code.

import type { Issue, IssueNode } from '../shared/types';
import { ruleIssue } from '../shared/report';
import { parseFindings, parseNode } from './htmlparse';

const MAX = 40;

/** Line number (1-based) of a position in a text. */
function lineAt(text: string, i: number): number {
  let n = 1;
  for (let k = text.indexOf('\n'); k !== -1 && k < i; k = text.indexOf('\n', k + 1)) n++;
  return n;
}

/** Same length as the source, with comments and script/style contents blanked, so positions still match. */
function blank(html: string): string {
  const keepLines = (s: string) => s.replace(/[^\n]/g, ' ');
  // One pass, left to right: a "<!--" inside a script is not a comment, and a "<script"
  // inside a comment is not a script. (Two passes let a "<!--" in a script's text blank
  // out the page up to the next "-->", tags and all.)
  return html.replace(/<!--[\s\S]*?(?:-->|$)|(<(script|style|textarea|template)\b[^>]*>)([\s\S]*?)(<\/\2\s*>|$)/gi, (m, open, _t, body, close) =>
    open === undefined ? keepLines(m) : open + keepLines(body) + close);
}

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1].toLowerCase();
    if (name.startsWith('<')) continue;
    if (!(name in out)) out[name] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

/** An attribute value as the browser reads it (the common character references). */
function decode(v: string): string {
  return v.replace(/&(quot|apos|#39|#34|lt|gt|amp);/g, (m, k) => ({ quot: '"', apos: "'", '#39': "'", '#34': '"', lt: '<', gt: '>', amp: '&' })[k as string] ?? m);
}

function shortTag(tag: string): string {
  return tag.length > 200 ? tag.slice(0, 200) + '...' : tag;
}

const HTTP_EQUIV = new Set(['content-type', 'content-language', 'default-style', 'refresh', 'set-cookie', 'x-ua-compatible', 'content-security-policy']);
const MIME = /^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+(\s*;.*)?$/i;
const TEXT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', 'password']);
const ATTR_TYPES: Record<string, Set<string>> = {
  maxlength: TEXT_TYPES,
  minlength: TEXT_TYPES,
  pattern: TEXT_TYPES,
  size: TEXT_TYPES,
  placeholder: new Set([...TEXT_TYPES, 'number']),
  multiple: new Set(['email', 'file']),
  accept: new Set(['file']),
  step: new Set(['number', 'range', 'date', 'month', 'week', 'time', 'datetime-local']),
};

/** Attributes every HTML element takes (HTML standard, 3.2.6), and RDFa's (HTML+RDFa, used by social media tags). */
const GLOBAL_ATTRS = new Set('accesskey autocapitalize autocorrect autofocus class contenteditable dir draggable enterkeyhint hidden id inert inputmode is itemid itemprop itemref itemscope itemtype lang nonce popover slot spellcheck style tabindex title translate writingsuggestions role xmlns xml:lang xml:space about content datatype inlist prefix property rel resource rev typeof vocab'.split(' '));
/** Attributes the HTML standard lists for these elements (4.2.4 link, 4.2.5 meta, 4.12.1 script). charset on script has a check of its own. */
const ELEMENT_ATTRS: Record<string, Set<string>> = {
  script: new Set('src type nomodule async defer blocking crossorigin fetchpriority integrity referrerpolicy charset'.split(' ')),
  link: new Set('href crossorigin rel media integrity hreflang type referrerpolicy sizes imagesrcset imagesizes as blocking color disabled fetchpriority'.split(' ')),
  meta: new Set('name http-equiv content charset media'.split(' ')),
};
/** Elements that can be disabled (HTML standard: form controls, and a link to a style sheet). */
const CAN_DISABLE = new Set(['button', 'input', 'select', 'textarea', 'optgroup', 'option', 'fieldset', 'link']);

/**
 * Is this a valid media query list? Asked of the browser the app runs in; without one, every
 * value passes. The browser keeps a query it cannot read as written (it does not say "not all"
 * for "(min-width 750px)"), but such a query is neither true nor false: it and its opposite
 * both fail to match. A query the browser can read always matches one of the two.
 */
const mediaCache = new Map<string, boolean>();
function mediaOk(q: string): boolean {
  const v = q.trim();
  if (!v || typeof matchMedia !== 'function') return true;
  let ok = mediaCache.get(v);
  if (ok === undefined) {
    ok = true;
    try {
      for (const part of v.split(/,(?![^(]*\))/)) {
        const core = part.trim().replace(/^(only|not)\s+/i, '');
        if (!core) { ok = false; break; }
        const opposite = core.startsWith('(') ? `not (${core})` : `not ${core}`;
        if (!matchMedia(core).matches && !matchMedia(opposite).matches) { ok = false; break; }
      }
    } catch {
      ok = true;
    }
    if (mediaCache.size > 2000) mediaCache.clear();
    mediaCache.set(v, ok);
  }
  return ok;
}

/**
 * Whose code a place in the HTML is, where the page itself says so plainly:
 * - Shopify marks the code it adds to every page head (the "content_for_header" object of its
 *   theme documentation) with performance marks named shopify.content_for_header.start / .end;
 * - Shopify wraps what an app adds through an app block or app embed in
 *   "<!-- BEGIN app block: shopify://apps/NAME/blocks/... -->" ... "<!-- END app block -->".
 * Anywhere else nothing is said: the theme's own code and other cases cannot be told apart reliably.
 */
export function originsOf(html: string): (at: number) => string {
  const spans: [number, number, string][] = [];
  const start = html.indexOf('shopify.content_for_header.start');
  const end = start === -1 ? -1 : html.indexOf('shopify.content_for_header.end', start);
  if (start !== -1 && end !== -1) spans.push([start, end, 'Another company\'s code: added by the site platform (Shopify\'s own code for the page head), not by your theme. ']);
  for (const m of html.matchAll(/<!--\s*BEGIN app block:\s*shopify:\/\/apps\/([a-z0-9-]{1,80})\/[^>]*?-->/gi)) {
    const close = html.indexOf('END app block', m.index! + m[0].length);
    spans.push([m.index!, close === -1 ? html.length : close, `Another company's code: added by the app "${m[1]}" (a Shopify app block), not by your theme. `]);
  }
  if (!spans.length) return () => '';
  // The innermost marked part wins (an app block can sit inside another part).
  spans.sort((a, b) => b[0] - a[0]);
  return (at) => spans.find(([a, b]) => at >= a && at < b)?.[2] ?? '';
}

export interface Sheet {
  /** Address of the .css file. */
  href: string;
  text: string;
  /** The file comes from another website, so it is another company's code. */
  other?: boolean;
}

/** HTML rules on the raw page source. */
export function htmlChecks(html: string): Issue[] {
  const issues: Issue[] = [];
  const src = blank(html);
  const found: Record<string, IssueNode[]> = {};
  const whose = originsOf(html);
  /** Where in the HTML the finding being added is (-1: not one place in the HTML). */
  let here = -1;
  const push = (rule: string, n: IssueNode) => {
    const list = (found[rule] ??= []);
    if (list.length >= MAX) return;
    const who = here >= 0 ? whose(here) : '';
    list.push(who ? { ...n, note: who + (n.note ?? '') } : n);
  };
  const bodyAt = src.search(/<body[\s>]/i);
  // Places inside <svg> or <template>, where other rules apply.
  const foreign: [number, number][] = [];
  for (const m of src.matchAll(/<(svg|math|template)\b[\s\S]*?<\/\1\s*>/gi)) foreign.push([m.index!, m.index! + m[0].length]);
  const inForeign = (i: number) => foreign.some(([a, b]) => i > a && i < b);

  for (const m of src.matchAll(/<([a-z][a-z0-9-]*)\b[^>]*>/gi)) {
    const tag = m[0];
    const name = m[1].toLowerCase();
    const at = m.index!;
    if (inForeign(at)) continue;
    here = at;
    const line = lineAt(html, at);
    const a = () => attrs(tag.slice(name.length + 1, -1));
    const real = html.slice(at, at + tag.length);
    // CSS in a style="..." attribute: the same rules as in a style sheet.
    if (/\sstyle\s*=/i.test(tag)) {
      const css = decode(a().style ?? '');
      if (css.trim() && !/\{\{|\{%|<%/.test(css))
        for (const [rule, n] of decls(css, 0, css.length, css, { where: 'this page', lineOffset: line - 1, inHtml: true, attrOf: name }, 6)) push(rule, n);
    }
    // disabled only works on form controls.
    if (/\sdisabled\b/i.test(tag) && !CAN_DISABLE.has(name) && !name.includes('-') && 'disabled' in a()) {
      const role = a().role;
      push('std-attr-disabled-not-control', { selector: `${name}[disabled]`, html: shortTag(real), note: `Line ${line}: disabled on <${name}>${role ? ` role="${role}"` : ''} does nothing; use aria-disabled="true"` });
    }
    // Attributes the HTML standard does not list for <script>, <link> and <meta>.
    if (name in ELEMENT_ATTRS) {
      const own = ELEMENT_ATTRS[name];
      const odd = Object.keys(a()).filter((k) => !own.has(k) && !GLOBAL_ATTRS.has(k) && !/^(data-|aria-|on)/.test(k));
      if (odd.length) push('std-attr-unknown', { selector: `${name}[${odd[0]}]`, html: shortTag(real), note: `Line ${line}: <${name}> has no ${odd.map((k) => `"${k}"`).join(', ')} attribute${odd.length > 1 ? 's' : ''} in HTML` });
    }
    if ((name === 'link' || name === 'source' || name === 'style') && /\smedia\s*=/i.test(tag)) {
      const m = decode(a().media ?? '');
      if (!/\{\{|\{%|<%/.test(m) && !mediaOk(m)) push('std-media-invalid', { selector: `${name}[media]`, html: shortTag(real), note: `Line ${line}: media="${m.slice(0, 80)}" is not a media query the browser can read, so it never applies` });
    }
    switch (name) {
      case 'td': {
        if (/\sscope\s*=/i.test(tag) && 'scope' in a()) push('std-td-scope', { selector: 'td[scope]', html: shortTag(real), note: `Line ${line}: scope="${a().scope}" on a <td>` });
        break;
      }
      case 'link': {
        const x = a();
        if ('as' in x && !/(^|\s)(preload|modulepreload)(\s|$)/i.test(x.rel ?? ''))
          push('std-link-as-not-preload', { selector: `link[rel="${x.rel ?? ''}"][as="${x.as}"]`, html: shortTag(real), note: `Line ${line}: rel="${x.rel ?? ''}" with as="${x.as}"` });
        break;
      }
      case 'meta': {
        const x = a();
        if ('http-equiv' in x && !HTTP_EQUIV.has(x['http-equiv'].trim().toLowerCase()))
          push('std-meta-http-equiv-invalid', { selector: `meta[http-equiv="${x['http-equiv']}"]`, html: shortTag(real), note: `Line ${line}: "${x['http-equiv']}" is not an HTML http-equiv value` });
        if (!['name', 'http-equiv', 'charset', 'itemprop', 'property'].some((k) => k in x))
          push('std-meta-empty', { selector: 'meta', html: shortTag(real), note: `Line ${line}: no name, http-equiv, charset, itemprop or property` });
        break;
      }
      case 'script': {
        const x = a();
        // charset only on a script that loads a file, and then only "utf-8".
        if ('charset' in x && (!('src' in x) || x.charset.trim().toLowerCase() !== 'utf-8'))
          push('std-script-charset', { selector: 'script[charset]', html: shortTag(real), note: 'src' in x ? `Line ${line}: charset="${x.charset}" (only "utf-8" is allowed)` : `Line ${line}: inline script with charset="${x.charset}"` });
        if (!('src' in x) && ('defer' in x || 'async' in x))
          push('std-script-defer-inline', { selector: `script[${'defer' in x ? 'defer' : 'async'}]:not([src])`, html: shortTag(real), note: `Line ${line}: ${'defer' in x ? 'defer' : 'async'} on a script with no src does nothing` });
        else if ('defer' in x && /^\s*module\s*$/i.test(x.type ?? ''))
          push('std-script-defer-inline', { selector: 'script[type="module"][defer]', html: shortTag(real), note: `Line ${line}: defer on a module script (modules already wait for the page)` });
        if ('type' in x) {
          const t = x.type.trim();
          if (t && !/^(module|importmap|speculationrules)$/i.test(t) && !MIME.test(t))
            push('std-script-type-invalid', { selector: `script[type="${t}"]`, html: shortTag(real), note: `Line ${line}: type="${t}"` });
        }
        break;
      }
      case 'input': {
        const x = a();
        const type = (x.type || 'text').trim().toLowerCase();
        for (const [attr, ok] of Object.entries(ATTR_TYPES))
          if (attr in x && !ok.has(type))
            push('std-attr-not-allowed', { selector: `input[type="${type}"][${attr}]`, html: shortTag(real), note: `Line ${line}: ${attr} does not work on type="${type}"` });
        if (type === 'hidden' && /^(on|off)$/i.test((x.autocomplete ?? '').trim()))
          push('std-hidden-autocomplete', { selector: 'input[type="hidden"][autocomplete]', html: shortTag(real), note: `Line ${line}: autocomplete="${x.autocomplete}" on a hidden field` });
        break;
      }
      case 'style':
        if (bodyAt !== -1 && at > bodyAt && !/<noscript\b[^>]*>(?:(?!<\/noscript>)[\s\S])*$/i.test(src.slice(0, at)))
          push('std-style-in-body', { selector: 'body style', html: shortTag(real), note: `Line ${line}` });
        break;
    }
  }

  here = -1;
  // Drop-downs with several pre-selected options.
  for (const m of src.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select\s*>/gi)) {
    if (/\bmultiple\b/i.test(m[1])) continue;
    const sel = (m[2].match(/<option\b[^>]*\bselected\b/gi) ?? []).length;
    if (sel > 1) {
      const open = html.slice(m.index!, m.index! + m[1].length + 8);
      push('std-select-many-selected', { selector: 'select', html: shortTag(open), note: `Line ${lineAt(html, m.index!)}: ${sel} options marked selected` });
    }
  }

  // What the HTML standard calls a parse error, and elements where they are not allowed.
  for (const f of parseFindings(html)) {
    here = f.at;
    push(f.rule, parseNode(html, f, shortTag));
  }
  here = -1;

  // CSS inside <style> blocks of this page.
  for (const m of html.matchAll(/<style\b([^>]*)>([\s\S]*?)<\/style\s*>/gi)) {
    if (inForeign(m.index!)) continue;
    const start = m.index! + m[0].indexOf('>') + 1;
    for (const [rule, n] of cssFindings(m[2], { where: 'this page', lineOffset: lineAt(html, start) - 1, inHtml: true })) push(rule, n);
  }

  for (const [rule, ns] of Object.entries(found)) if (ns.length) issues.push(ruleIssue(rule, ns));
  return issues;
}

/** CSS rules on one style sheet file. */
export function sheetChecks(sheet: Sheet): Issue[] {
  const found: Record<string, IssueNode[]> = {};
  for (const [rule, n] of cssFindings(sheet.text, { where: sheet.href, lineOffset: 0, inHtml: false })) {
    // Another company's file: one finding of its own kind, mistakes only. Old-browser prefixes
    // and newer features are that company's choices, not mistakes to write to them about.
    if (sheet.other && (!OTHER_COMPANY_RULES.has(rule) || OLD_BROWSER_TRICK.test(n.html) || /old browser hack/.test(n.note ?? ''))) continue;
    const list = (found[sheet.other ? 'std-css-other-company' : rule] ??= []);
    if (list.length < (sheet.other ? MAX_OTHER : MAX)) list.push(n);
  }
  return Object.entries(found).map(([rule, ns]) => ruleIssue(rule, ns));
}

const OTHER_COMPANY_RULES = new Set(['std-css-parse-error', 'std-css-charset-misplaced', 'std-css-invalid-selector', 'std-css-invalid-value', 'std-css-unknown-property']);
/**
 * Lines written on purpose for browsers of long ago ("*zoom: 1", "filter: alpha(opacity=50)",
 * "cursor: hand"). In our own files they are worth a look; in a library they are not a mistake
 * to write to its makers about.
 */
const OLD_BROWSER_TRICK = /(?:^|[;{\s])[*_][a-z-]+\s*:|\bfilter\s*:\s*(?:alpha|progid)|(?:^|[;{\s])(?:behavior|zoom|scrollbar-[a-z0-9-]+|-ms-[a-z-]+|-moz-[a-z-]+|-o-[a-z-]+|-webkit-[a-z-]+)\s*:|expression\(|cursor\s*:\s*hand\b|\\9|:\s*-(?:ms|moz|o|webkit)-/i;
/** Most mistakes kept for one style file of another company. */
const MAX_OTHER = 15;

// ---------------- CSS ----------------

const supportsCache = new Map<string, boolean>();
function supports(prop: string, value: string): boolean {
  const k = prop + ':' + value;
  let v = supportsCache.get(k);
  if (v === undefined) {
    try {
      v = CSS.supports(prop, value);
    } catch {
      v = false;
    }
    if (supportsCache.size > 20000) supportsCache.clear();
    supportsCache.set(k, v);
  }
  return v;
}
const known = (prop: string) => supports(prop, 'inherit');

function selectorOk(sel: string): boolean {
  // Prefixed pseudo-classes for other browsers are fine there; only judge the rest.
  if (/:-(moz|ms|o)-|::-(moz|ms|o)-|::?-webkit-/i.test(sel)) return true;
  if (/&/.test(sel)) return true;
  const k = 'sel:' + sel;
  let v = supportsCache.get(k);
  if (v === undefined) {
    try {
      document.createDocumentFragment().querySelector(sel.replace(/^::?[a-z-]+$/i, '*').replace(/::?(before|after|first-line|first-letter|placeholder|marker|selection|backdrop|file-selector-button|part\([^)]*\)|slotted\([^)]*\)|cue)(\([^)]*\))?/gi, '') || '*');
      v = true;
    } catch {
      v = false;
    }
    supportsCache.set(k, v);
  }
  return v;
}

/** Newer CSS features and the browsers that do not have them yet. */
const FEATURES: { test: (prop: string, value: string, block: Map<string, string>) => boolean; name: string; who: string }[] = [
  { test: (p, _v, b) => p === 'backdrop-filter' && !b.has('-webkit-backdrop-filter'), name: 'backdrop-filter without -webkit-backdrop-filter', who: 'Safari and iPhone/iPad (iOS) 17 and older' },
  { test: (p) => p === 'text-wrap' || p === 'text-wrap-style', name: 'text-wrap', who: 'Safari 17.3 and older, Firefox 120 and older' },
  { test: (_p, v) => /\b\d*\.?\d+(dvh|svh|lvh|dvw|svw|lvw)\b/.test(v), name: 'dynamic viewport units (dvh / svh)', who: 'Safari 15.3 and older, Chrome 107 and older' },
  { test: (_p, v) => /\bcolor-mix\(/.test(v), name: 'color-mix()', who: 'Safari 16.1 and older, Chrome 110 and older' },
  { test: (p) => p === 'field-sizing' || p === 'interpolate-size', name: 'field-sizing / interpolate-size', who: 'Safari and Firefox' },
  { test: (p) => p === 'anchor-name' || p === 'position-anchor', name: 'anchor positioning', who: 'Safari 18 and older, Firefox' },
  // MDN browser-compat-data (css.properties.mask): before these versions the unprefixed shorthand
  // is read but has no effect; -webkit-mask works there.
  { test: (p, _v, b) => p === 'mask' && !b.has('-webkit-mask'), name: 'mask without -webkit-mask', who: 'Chrome, Edge and Android browsers before version 120 (late 2023), Samsung Internet before 25, and Safari / iPhone before 15.4' },
];
const SELECTOR_FEATURES: { re: RegExp; name: string; who: string }[] = [
];

interface CssOpts {
  where: string;
  lineOffset: number;
  inHtml: boolean;
  /** CSS in the style attribute of this element (not in a style block or file). */
  attrOf?: string;
}

/** Walks a style sheet and yields [rule id, finding] pairs. */
function* cssFindings(css: string, o: CssOpts): Generator<[string, IssueNode]> {
  // Blank comments (keeping line breaks) so positions match the original.
  let text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const unclosed = text.indexOf('/*');
  if (unclosed !== -1) {
    yield ['std-css-parse-error', node(css, unclosed, o, 'A comment is opened with /* but never closed')];
    text = text.slice(0, unclosed);
  }
  // @charset: only allowed as the very first bytes of a .css file.
  for (const m of text.matchAll(/@charset\b[^;]*;?/gi)) {
    if (o.inHtml || m.index! > 0) yield ['std-css-charset-misplaced', node(css, m.index!, o, o.inHtml ? '@charset inside a <style> block' : '@charset is not the first line of the file')];
  }
  yield* block(text, 0, text.length, css, o, 0);
}

function node(css: string, i: number, o: CssOpts, note: string, code?: string): IssueNode {
  const line = lineAt(css, i) + o.lineOffset;
  const where = o.attrOf ? `Line ${line} of this page, in a style attribute` : o.inHtml ? `Line ${line} of this page` : `${o.where}, line ${line}`;
  const snip = (code ?? css.slice(i, i + 120).split('\n')[0]).trim().slice(0, 160);
  return { selector: o.attrOf ? `${o.attrOf}[style]` : o.inHtml ? 'style' : `link[href*="${shortName(o.where)}"]`, html: snip, note: `${where}: ${note}` };
}

function shortName(href: string): string {
  try {
    return new URL(href).pathname.split('/').pop() || href;
  } catch {
    return href;
  }
}

/** Index of the brace that closes the one at `open`, skipping strings. */
function closeOf(t: string, open: number, end: number): number {
  let depth = 0;
  for (let i = open; i < end; i++) {
    const c = t[i];
    if (c === '"' || c === "'") {
      const j = t.indexOf(c, i + 1);
      if (j === -1 || j > end) return -1;
      i = j;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

/** Prefixed properties whose standard form most browsers do not take yet. */
const PREFIX_STILL_NEEDED = new Set(['box-orient', 'line-clamp', 'text-size-adjust', 'box-decoration-break', 'text-stroke', 'text-fill-color']);

const NESTED_AT = /^@(media|supports|layer|container|document|-moz-document|scope|starting-style)\b/i;
const SKIP_AT = /^@(font-face|page|keyframes|-webkit-keyframes|-moz-keyframes|counter-style|property|font-feature-values|font-palette-values|view-transition|position-try)\b/i;

function* block(t: string, from: number, to: number, css: string, o: CssOpts, depth: number): Generator<[string, IssueNode]> {
  let i = from;
  while (i < to) {
    while (i < to && /[\s;]/.test(t[i])) i++;
    if (i >= to) break;
    if (t[i] === '}') {
      yield ['std-css-parse-error', node(css, i, o, 'An extra } with no matching {')];
      i++;
      continue;
    }
    const brace = t.indexOf('{', i);
    const semi = t.indexOf(';', i);
    if (t[i] === '@' && (semi !== -1 && semi < to && (brace === -1 || semi < brace))) {
      i = semi + 1; // @import, @charset, @layer a, b;
      continue;
    }
    if (brace === -1 || brace >= to) {
      const rest = t.slice(i, to).trim();
      if (rest) yield ['std-css-parse-error', node(css, i, o, 'Text after the last rule that is not inside { }')];
      break;
    }
    const close = closeOf(t, brace, to);
    const prelude = t.slice(i, brace).trim();
    if (close === -1) {
      yield ['std-css-parse-error', node(css, brace, o, 'A { is never closed with }', prelude.slice(0, 120) + ' {')];
      break;
    }
    if (prelude.startsWith('@')) {
      // A browser-prefixed at-rule (@-webkit-keyframes): listed, and whether the standard one is in the file too.
      const pre = /^@-(webkit|moz|ms|o)-([a-z-]+)\s*([^\s{]*)/i.exec(prelude);
      if (pre) {
        const name = pre[3].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const both = new RegExp(`@${pre[2]}\\s+${name}\\s*\\{`, 'i').test(t);
        yield ['std-css-vendor-prefix', node(css, i, o, both ? `@-${pre[1]}-${pre[2]}${pre[3] ? ' ' + pre[3] : ''}: the standard @${pre[2]} is in the file too, so this one is only for old browsers` : `@-${pre[1]}-${pre[2]} has no standard @${pre[2]}${pre[3] ? ' ' + pre[3] : ''} next to it`, prelude.slice(0, 120) + ' {')];
      }
      if (NESTED_AT.test(prelude) && depth < 6) yield* block(t, brace + 1, close, css, o, depth + 1);
      else if (!SKIP_AT.test(prelude) && !/^@/.test(prelude)) yield* decls(t, brace + 1, close, css, o, depth);
    } else {
      if (!prelude) yield ['std-css-parse-error', node(css, brace, o, 'A { with no selector before it')];
      else {
        for (const part of prelude.split(/,(?![^(]*\))/)) {
          const sel = part.trim();
          if (!sel || !selectorOk(sel)) {
            yield ['std-css-invalid-selector', node(css, i, o, sel ? `"${sel.slice(0, 80)}" is not a valid selector` : 'Empty selector in a list (an extra comma)', prelude.slice(0, 160))];
            break;
          }
        }
        for (const f of SELECTOR_FEATURES)
          if (f.re.test(prelude)) yield ['compat-css-feature', node(css, i, o, `${f.name} does not work in ${f.who}`, prelude.slice(0, 160))];
      }
      yield* decls(t, brace + 1, close, css, o, depth);
    }
    i = close + 1;
  }
}

function* decls(t: string, from: number, to: number, css: string, o: CssOpts, depth: number): Generator<[string, IssueNode]> {
  // Split on ; at this level; anything with { } inside is a nested rule.
  const parts: [number, string][] = [];
  let start = from;
  let par = 0;
  for (let i = from; i < to; i++) {
    const c = t[i];
    if (c === '"' || c === "'") {
      const j = t.indexOf(c, i + 1);
      i = j === -1 || j > to ? to : j;
    } else if (c === '(') par++;
    else if (c === ')') par = Math.max(0, par - 1);
    else if (c === '{' && depth < 6) {
      const close = closeOf(t, i, to);
      if (close === -1) break;
      yield* block(t, start, close + 1, css, o, depth + 1);
      i = close;
      start = close + 1;
    } else if (c === ';' && par === 0) {
      parts.push([start, t.slice(start, i)]);
      start = i + 1;
    }
  }
  if (start < to) parts.push([start, t.slice(start, to)]);
  const seen = new Map<string, string>();
  const list: [number, string, string][] = [];
  for (const [at, raw] of parts) {
    const d = raw.trim();
    if (!d) continue;
    const pos = at + raw.indexOf(d);
    const colon = d.indexOf(':');
    if (colon <= 0) {
      yield ['std-css-parse-error', node(css, pos, o, `"${d.slice(0, 60)}" is missing a colon (property: value)`, d)];
      continue;
    }
    const prop = d.slice(0, colon).trim().toLowerCase();
    const value = d.slice(colon + 1).replace(/!\s*important\s*$/i, '').trim();
    seen.set(prop, value);
    list.push([pos, prop, value]);
  }
  for (const [pos, prop, value] of list) {
    if (prop.startsWith('--')) continue; // custom properties may hold anything
    const code = `${prop}: ${value}`;
    if (/^[*_]/.test(prop) || !/^-?[a-z][a-z0-9-]*$/.test(prop)) {
      yield ['std-css-unknown-property', node(css, pos, o, `"${prop}" is not a CSS property (old browser hack or typo)`, code)];
      continue;
    }
    const prefixed = /^-[a-z]+-/.exec(prop);
    if (prefixed) {
      // Every prefixed line is listed, and whether the standard one is next to it.
      const std = prop.slice(prefixed[0].length);
      const note = seen.has(std)
        ? `${prop}: the standard ${std} is next to it, so this line is only for old browsers`
        : PREFIX_STILL_NEEDED.has(std)
          ? `${prop}: most browsers still need the prefix for this one`
          : known(std)
            ? `${prop} has no standard ${std} next to it`
            : `${prop} only works in some browsers and has no standard form`;
      yield ['std-css-vendor-prefix', node(css, pos, o, note, code)];
      continue;
    }
    if (!known(prop)) {
      yield ['std-css-unknown-property', node(css, pos, o, `"${prop}" is not a CSS property this browser knows`, code)];
      continue;
    }
    for (const f of FEATURES) {
      if (!f.test(prop, value, seen)) continue;
      // The same property, earlier in the same rule, written without the newer feature: older
      // browsers use that line and skip this one. That is how a fallback is meant to be written.
      if (list.some(([at, p2, v2]) => at < pos && p2 === prop && !f.test(p2, v2, seen))) continue;
      yield ['compat-css-feature', node(css, pos, o, `${f.name} does not work in ${f.who}`, code)];
    }
    // Values with variables, functions of other browsers or IE hacks cannot be judged here.
    if (!value) {
      yield ['std-css-invalid-value', node(css, pos, o, `${prop} has no value`, code)];
      continue;
    }
    if (/var\(|env\(|attr\(|expression\(|-(webkit|moz|ms|o)-|\\9|progid:/i.test(value)) continue;
    if (supports(prop, value)) continue;
    // inherit, initial, unset, revert: only allowed alone, never next to other values.
    const wide = /(^|\s)(inherit|initial|unset|revert|revert-layer)(\s|$)/i.exec(value);
    if (wide && value.trim().toLowerCase() !== wide[2].toLowerCase())
      yield ['std-css-invalid-value', node(css, pos, o, `"${value.slice(0, 80)}" for ${prop} mixes ${wide[2]} with other values. ${wide[2]} must stand alone, so the browser drops the whole line`, code)];
    else yield ['std-css-invalid-value', node(css, pos, o, `"${value.slice(0, 80)}" is not a valid value for ${prop}`, code)];
  }
}
