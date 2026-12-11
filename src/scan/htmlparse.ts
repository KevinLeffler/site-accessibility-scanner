// The page's HTML read by a parser that follows the WHATWG HTML standard (parse5, MIT), the
// same way a browser reads it. Finds the places where the standard calls the HTML a "parse
// error" (the browser has to guess what was meant), and elements put where the standard does
// not allow them. Runs in the app on the HTML the server sent, never inside the page.
//
// parse5 reports the errors of its tokenizer (character codes, tag syntax, comments) itself.
// It does not report most errors of the tree-building step in the page body, so those few are
// worked out here from the parser's own list of open elements, at the moment the standard
// names them (pinned parse5 version: see package.json):
//   - an end tag with nothing open to close ("any other end tag" with no match, </p> with no
//     open <p>, a block end tag with no such element in scope);
//   - an element still open when its parent's end tag comes (the parent is not the current
//     node after the implied end tags), and a <p> closed by a block while something inside it
//     is still open ("close a p element");
//   - a heading start tag while the current node is a heading.
//
// Parse errors left out on purpose, because every browser reads them the same harmless way and
// most pages have some (they would bury the ones that change what visitors get):
//   - missing-doctype, non-conforming-doctype: the doctype has its own check (std-doctype-missing),
//     and old doctypes still give the standard layout mode;
//   - invalid-first-character-of-tag-name, unexpected-question-mark-instead-of-tag-name: a "<"
//     in text ("a < b", "<3") or an XML line ("<?xml ...?>"), shown or skipped as written;
//   - control-character-in-input-stream, noncharacter-in-input-stream, surrogate-in-input-stream:
//     invisible characters pasted from other programs;
//   - misplaced-start-tag-for-head-element, abandoned-head-element-child: a <link>, <meta> or
//     <style> between </head> and <body>; the browser moves it into the head;
//   - errors inside <svg> and <math>, which follow XML-like rules of their own.

import { Parser, InsertionMode } from 'parse5';
import type { DefaultTreeAdapterTypes } from 'parse5';
import type { IssueNode } from '../shared/types';

type El = DefaultTreeAdapterTypes.Element;
type Node = DefaultTreeAdapterTypes.Node;
const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** Our own rules, each a group of parse errors with one plain explanation. */
export type ParseRule = 'std-html-stray-end-tag' | 'std-html-unclosed-element' | 'std-html-char-ref' | 'std-html-syntax' | 'std-html-heading-in-heading' | 'std-html-block-in-phrasing';

/** parse5's own error names, by our rule. Names not listed here are dropped (see the top of the file). */
const TOKENIZER: Record<string, { rule: ParseRule; say: string }> = {
  'missing-semicolon-after-character-reference': { rule: 'std-html-char-ref', say: 'A character code (&name or &#123) has no ; at its end' },
  'unknown-named-character-reference': { rule: 'std-html-char-ref', say: 'An & starts a character code that does not exist' },
  'absence-of-digits-in-numeric-character-reference': { rule: 'std-html-char-ref', say: '&# is not followed by a number' },
  'null-character-reference': { rule: 'std-html-char-ref', say: 'A character code for character 0, which is not allowed' },
  'character-reference-outside-unicode-range': { rule: 'std-html-char-ref', say: 'A character code bigger than any character' },
  'surrogate-character-reference': { rule: 'std-html-char-ref', say: 'A character code for half of a character pair' },
  'noncharacter-character-reference': { rule: 'std-html-char-ref', say: 'A character code for a code that is not a character' },
  'control-character-reference': { rule: 'std-html-char-ref', say: 'A character code for an invisible control character' },
  'duplicate-attribute': { rule: 'std-html-syntax', say: 'The same attribute twice on one tag: the browser keeps the first and drops the second' },
  'missing-whitespace-between-attributes': { rule: 'std-html-syntax', say: 'Two attributes with no space between them' },
  'unexpected-character-in-attribute-name': { rule: 'std-html-syntax', say: 'A quote or < inside an attribute name' },
  'unexpected-equals-sign-before-attribute-name': { rule: 'std-html-syntax', say: 'An = with no attribute name before it' },
  'unexpected-character-in-unquoted-attribute-value': { rule: 'std-html-syntax', say: 'A quote, <, = or ` inside an attribute value that has no quotes around it' },
  'missing-attribute-value': { rule: 'std-html-syntax', say: 'An = with no value after it' },
  'unexpected-solidus-in-tag': { rule: 'std-html-syntax', say: 'A / in the middle of a tag' },
  'non-void-html-element-start-tag-with-trailing-solidus': { rule: 'std-html-syntax', say: 'A tag that must have an end tag is written as <tag/>: the browser ignores the / and the element stays open' },
  'end-tag-with-attributes': { rule: 'std-html-syntax', say: 'An end tag with attributes, which browsers ignore' },
  'end-tag-with-trailing-solidus': { rule: 'std-html-syntax', say: 'An end tag written as </tag/>' },
  'missing-end-tag-name': { rule: 'std-html-syntax', say: '</> with no tag name' },
  'eof-in-tag': { rule: 'std-html-syntax', say: 'The page ends in the middle of a tag' },
  'eof-before-tag-name': { rule: 'std-html-syntax', say: 'The page ends right after a <' },
  'unexpected-null-character': { rule: 'std-html-syntax', say: 'A character 0 in the page' },
  'cdata-in-html-content': { rule: 'std-html-syntax', say: '<![CDATA[ outside <svg> or <math>, which HTML reads as a comment' },
  'abrupt-closing-of-empty-comment': { rule: 'std-html-syntax', say: 'A comment closed as <!--> or <!--->' },
  'incorrectly-closed-comment': { rule: 'std-html-syntax', say: 'A comment closed with --!>' },
  'incorrectly-opened-comment': { rule: 'std-html-syntax', say: 'A comment opened with <! but not <!--' },
  'nested-comment': { rule: 'std-html-syntax', say: 'A <!-- inside a comment' },
  'eof-in-comment': { rule: 'std-html-syntax', say: 'A comment is never closed, so the rest of the page is hidden in it' },
  'end-tag-without-matching-open-element': { rule: 'std-html-stray-end-tag', say: 'An end tag in the head with nothing open to close' },
  'closing-of-element-with-open-child-elements': { rule: 'std-html-unclosed-element', say: 'An element is still open when the element around it ends' },
  'eof-in-element-that-can-contain-only-text': { rule: 'std-html-unclosed-element', say: 'A <title>, <textarea> or <script> is never closed' },
  'open-elements-left-after-eof': { rule: 'std-html-unclosed-element', say: 'Elements are still open at the end of the page' },
};

// Element groups of the HTML standard, tree construction (13.2.4.2 and 13.2.6.4.7).
const SPECIAL = new Set('address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp'.split(' '));
const SCOPE = new Set('applet caption html table td th marquee object template'.split(' '));
/** Elements the parser closes by itself ("generate implied end tags"): leaving them open is fine. */
const IMPLIED = new Set('dd dt li optgroup option p rb rp rt rtc'.split(' '));
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
/** End tags handled as "has an element in scope" (not "any other end tag"). */
const SCOPED_END = new Set('address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section summary ul form applet marquee object dd dt li h1 h2 h3 h4 h5 h6'.split(' '));
/** Start tags that close an open <p> first ("close a p element"). */
const CLOSES_P = new Set('address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing form plaintext hr xmp li dd dt'.split(' '));
/** Formatting elements: their end tags look past blocks for the element (the "adoption agency" steps). */
const FORMATTING = new Set('a b big code em font i nobr s small strike strong tt u'.split(' '));
/** Open elements still allowed when the body ends. */
const OK_AT_BODY_END = new Set('dd dt li optgroup option p rb rp rt rtc tbody td tfoot th thead tr body html'.split(' '));

interface Tok {
  tagName: string;
  location?: { startOffset: number; endOffset: number; startLine: number } | null;
}
type P5 = {
  openElements: { items: El[]; stackTop: number };
  insertionMode: number;
  currentNotInHTML: boolean;
};

export interface ParseFinding {
  rule: ParseRule;
  at: number;
  end: number;
  line: number;
  note: string;
}

const isHtml = (e: El) => e.namespaceURI === HTML_NS;

/**
 * Reads the HTML the way the HTML standard says a browser does, and lists what the standard
 * calls an error there, in our own groups (see the top of this file).
 */
export function parseFindings(html: string): ParseFinding[] {
  const out: ParseFinding[] = [];
  const lineAt = (i: number) => {
    let n = 1;
    for (let k = html.indexOf('\n'); k !== -1 && k < i; k = html.indexOf('\n', k + 1)) n++;
    return n;
  };
  const tagOf = (e: El) => `<${e.tagName}>`;
  const add = (rule: ParseRule, at: number, end: number, note: string, line?: number) => out.push({ rule, at, end, line: line ?? lineAt(at), note });
  let bodyEnded = false;

  class Checked extends (Parser as unknown as new (opts: object) => object) {
    /** The open elements from the top (current node) down; empty outside the body or in svg/math. */
    private open(): El[] | null {
      const p = this as unknown as P5;
      if (p.currentNotInHTML) return null;
      if (p.insertionMode !== InsertionMode.IN_BODY && p.insertionMode !== InsertionMode.IN_CELL && p.insertionMode !== InsertionMode.IN_CAPTION) return null;
      return p.openElements.items.slice(0, p.openElements.stackTop + 1).reverse();
    }
    onStartTag(token: Tok) {
      const open = this.open();
      const name = token.tagName;
      const loc = token.location;
      if (open && loc) {
        // A heading started while a heading is the current node: the browser closes the first one.
        if (HEADINGS.has(name) && open[0] && isHtml(open[0]) && HEADINGS.has(open[0].tagName))
          add('std-html-heading-in-heading', loc.startOffset, loc.endOffset, `<${name}> starts inside <${open[0].tagName}>: the browser ends the <${open[0].tagName}> here`, loc.startLine);
        // A block closes an open <p>; anything still open inside the <p> is cut off with it.
        if (CLOSES_P.has(name)) {
          const above: El[] = [];
          for (const e of open) {
            if (isHtml(e) && e.tagName === 'p') {
              const left = above.filter((x) => !(isHtml(x) && IMPLIED.has(x.tagName)));
              if (left.length) add('std-html-unclosed-element', loc.startOffset, loc.endOffset, `<${name}> closes the open <p>, but ${left.map(tagOf).reverse().join(' ')} inside it was never closed`, loc.startLine);
              break;
            }
            if (SCOPE.has(e.tagName) || e.tagName === 'button' || !isHtml(e)) break;
            above.push(e);
          }
        }
      }
      (Parser.prototype as unknown as { onStartTag(t: Tok): void }).onStartTag.call(this, token);
    }
    onEndTag(token: Tok) {
      const open = this.open();
      const name = token.tagName;
      const loc = token.location;
      if (open && loc) this.checkEnd(open, name, loc);
      (Parser.prototype as unknown as { onEndTag(t: Tok): void }).onEndTag.call(this, token);
    }
    onEof(token: Tok) {
      const open = this.open();
      if (open && !bodyEnded) this.stillOpenAtEnd(open, html.length, 'the end of the page');
      (Parser.prototype as unknown as { onEof(t: Tok): void }).onEof.call(this, token);
    }
    private stillOpenAtEnd(open: El[], at: number, where: string) {
      bodyEnded = true;
      const left = open.filter((e) => isHtml(e) && !OK_AT_BODY_END.has(e.tagName));
      if (!left.length) return;
      // Each element left open is a place of its own: where it starts.
      for (const e of left.slice(-10).reverse()) {
        const s = e.sourceCodeLocation?.startTag;
        add('std-html-unclosed-element', s?.startOffset ?? at, s?.endOffset ?? at, `${tagOf(e)} is never closed before ${where}`, s?.startLine);
      }
    }
    private checkEnd(open: El[], name: string, loc: NonNullable<Tok['location']>) {
      if (name === 'body' || name === 'html') {
        this.stillOpenAtEnd(open, loc.startOffset, `</${name}>`);
        return;
      }
      if (name === 'br') {
        add('std-html-stray-end-tag', loc.startOffset, loc.endOffset, '</br> is not a tag: the browser reads it as <br>', loc.startLine);
        return;
      }
      // Table parts are handled by the table rules of the parser.
      if (/^(td|th|tr|tbody|thead|tfoot|table|caption|col|colgroup)$/.test(name)) return;
      const same = (e: El) => isHtml(e) && (HEADINGS.has(name) ? HEADINGS.has(e.tagName) : e.tagName === name);
      const above: El[] = [];
      let found: El | null = null;
      for (const e of open) {
        if (same(e)) {
          found = e;
          break;
        }
        if (name === 'p' || SCOPED_END.has(name) || FORMATTING.has(name)) {
          if (!isHtml(e) || SCOPE.has(e.tagName) || (name === 'p' && e.tagName === 'button') || (name === 'li' && /^(ol|ul)$/.test(e.tagName))) break;
        } else if (!isHtml(e) || SPECIAL.has(e.tagName)) break;
        above.push(e);
      }
      if (!found) {
        add('std-html-stray-end-tag', loc.startOffset, loc.endOffset, name === 'p' ? '</p> with no open <p>: the browser adds an empty paragraph here' : `</${name}> with no open <${HEADINGS.has(name) ? 'h1> to <h6' : name}> to close: the browser ignores it`, loc.startLine);
        return;
      }
      const left = above.filter((e) => !(isHtml(e) && IMPLIED.has(e.tagName)));
      if (left.length) {
        const inner = left[0];
        const s = inner.sourceCodeLocation?.startTag;
        add('std-html-unclosed-element', s?.startOffset ?? loc.startOffset, s?.endOffset ?? loc.endOffset,
          `${left.map(tagOf).reverse().join(' ')} ${left.length > 1 ? 'are' : 'is'} still open when </${name}> (line ${loc.startLine}) ends the <${found.tagName}> around ${left.length > 1 ? 'them' : 'it'}`, s?.startLine);
      }
    }
  }

  let doc: DefaultTreeAdapterTypes.Document;
  try {
    doc = (Checked as unknown as { parse(h: string, o: object): DefaultTreeAdapterTypes.Document }).parse(html, {
      sourceCodeLocationInfo: true,
      onParseError: (e: { code: string; startOffset: number; endOffset: number; startLine: number }) => {
        const t = TOKENIZER[e.code];
        if (!t) return;
        // A character code error is told at its end: show it from its "&".
        const amp = t.rule === 'std-html-char-ref' ? html.lastIndexOf('&', e.startOffset) : -1;
        const at = amp !== -1 && e.startOffset - amp <= 40 ? amp : e.startOffset;
        const say = amp === at && at !== e.startOffset ? `${t.say}: "${html.slice(at, Math.min(e.startOffset + 4, at + 40)).replace(/\s+/g, ' ')}"` : t.say;
        add(t.rule, at, Math.max(e.endOffset, at + 1, t.rule === 'std-html-char-ref' ? e.startOffset + 4 : 0), say, e.startLine);
      },
    });
  } catch {
    return out;
  }
  contentModel(doc, add);
  return out;
}

// ---------- content model (HTML standard, "Content model" of each element) ----------

/** Elements whose content model is phrasing content only (text and inline elements). */
const PHRASING_ONLY = new Set('h1 h2 h3 h4 h5 h6 p span em strong b i small label button code abbr cite q sub sup mark time u s pre dfn kbd samp var bdi bdo data output'.split(' '));
/** Flow content that is not phrasing content (blocks, sections, lists, tables). */
const BLOCKS = new Set('address article aside blockquote details dialog div dl fieldset figure footer form header hgroup hr main menu nav ol p pre search section table ul'.split(' '));
/** Elements whose content model is "transparent": they take the content model of their parent. */
const TRANSPARENT = new Set('a ins del map object video audio canvas slot noscript'.split(' '));

function contentModel(doc: DefaultTreeAdapterTypes.Document, add: (rule: ParseRule, at: number, end: number, note: string, line?: number) => void) {
  const walk = (n: Node, phrasing: El | null, heading: El | null) => {
    const kids = (n as El).childNodes ?? [];
    for (const k of kids) {
      if (!('tagName' in k)) continue;
      const e = k as El;
      if (!isHtml(e)) continue; // svg and math have rules of their own
      const tag = e.tagName;
      const s = e.sourceCodeLocation?.startTag;
      // Only elements written in the HTML (the parser adds some, such as <tbody>, by itself).
      if (s) {
        if (HEADINGS.has(tag) && heading) add('std-html-heading-in-heading', s.startOffset, s.endOffset, `<${tag}> is inside <${heading.tagName}>`, s.startLine);
        else if (BLOCKS.has(tag) && phrasing) add('std-html-block-in-phrasing', s.startOffset, s.endOffset, `<${tag}> is inside <${phrasing.tagName}>, which may only hold text and inline elements`, s.startLine);
      }
      // A custom element (a name with a dash) takes the content model of where it is, like <a>.
      const transparent = TRANSPARENT.has(tag) || tag.includes('-');
      const nextPhrasing = PHRASING_ONLY.has(tag) ? e : transparent ? phrasing : null;
      const nextHeading = HEADINGS.has(tag) ? e : transparent || PHRASING_ONLY.has(tag) ? heading : null;
      // Report each wrong place once: not again for what is inside the wrong element.
      if (s && ((HEADINGS.has(tag) && heading) || (BLOCKS.has(tag) && phrasing))) continue;
      walk(tag === 'template' ? (e as unknown as { content: Node }).content : e, nextPhrasing, nextHeading);
    }
  };
  walk(doc, null, null);
}

/** One finding per place, as the source checks write them. */
export function parseNode(html: string, f: ParseFinding, shortTag: (t: string) => string): IssueNode {
  const code = html.slice(f.at, Math.min(f.end, f.at + 200)).replace(/\s+/g, ' ');
  return { selector: `line ${f.line}`, html: shortTag(code || html.slice(f.at, f.at + 40)), note: `Line ${f.line}: ${f.note}` };
}
