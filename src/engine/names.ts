// Checks that compare what a sighted person sees with what assistive tech reads out:
// - WCAG 2.5.3 Label in Name: the words on a control must be in its accessible name, in order;
// - WCAG 2.4.4 (failure F63): links with the same name and the same surrounding text that go
//   to different places.
// The accessible names come from axe-core's own name computation.

import axe from 'axe-core';

export interface Found {
  el: Element;
  note: string;
}

type AxeMore = {
  commons: { dom: { isVisibleOnScreen?: (el: Element) => boolean } };
};

/** Lower-case words: letters and digits only, every other sign is a space. */
export function words(text: string): string[] {
  return text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Are all the words of `seen` in `name`, in the same order? */
export function inOrder(seen: string[], name: string[]): boolean {
  let i = 0;
  for (const w of name) if (i < seen.length && w === seen[i]) i++;
  if (i === seen.length) return true;
  // The same letters written together or apart ("e-mail" and "email") count as the same.
  return name.join('').includes(seen.join(''));
}

const short = (s: string, n = 80) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '...' : t;
};

// Icon fonts draw a picture from a word ("search", "shopping_cart"): that word is not seen.
const ICON_FONT = /icon|symbol|awesome|glyph|fontello|ionicons|feather/i;
const SKIP_TEXT = 'script, style, noscript, template, select, option, datalist, textarea, svg title, svg desc';

/** The text a sighted person sees in `root`: text on screen, not inside `skip`. */
function seenText(root: Element, skip?: Element): string {
  const onScreen = (axe as unknown as AxeMore).commons.dom.isVisibleOnScreen;
  const cache = new Map<Element, boolean>();
  const shows = (el: Element) => {
    let v = cache.get(el);
    if (v === undefined) {
      const cs = getComputedStyle(el);
      v = !el.closest(SKIP_TEXT) && !(skip && skip.contains(el)) && !ICON_FONT.test(cs.fontFamily) && (onScreen ? onScreen(el) : el.getClientRects().length > 0 && cs.visibility !== 'hidden');
      cache.set(el, v);
    }
    return v;
  };
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (p && n.textContent?.trim() && shows(p)) out.push(n.textContent);
  }
  return out.join(' ');
}

/** Has a name an author gave it on purpose (axe-core's own check covers those links and buttons). */
const hasAuthorName = (el: Element) => !!(el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby')?.trim());

const CONTENT_NAMED = 'a[href], button, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], summary';
const LABELLED = 'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]), select, textarea, meter, progress, output';

/**
 * Controls whose visible words are not all in their accessible name, in order (WCAG 2.5.3).
 * Speech users say what they see ("click Cart"): if the name read out is different, nothing happens.
 */
export function labelNotInName(isVisible: (el: Element) => boolean): Found[] {
  const out: Found[] = [];
  const check = (el: Element, seen: string) => {
    const seenWords = words(seen);
    // No words on it (an icon, an arrow or a cross): nothing to compare. A long block
    // (a whole product card that is one link) has no single label to compare either.
    if (!seenWords.length || seenWords.length > 12) return;
    let name = '';
    try {
      name = axe.commons.text.accessibleText(el);
    } catch {
      return;
    }
    const nameWords = words(name);
    if (!nameWords.length) return; // no name at all: other checks report that
    if (inOrder(seenWords, nameWords)) return;
    out.push({ el, note: `It shows "${short(seen)}", but assistive tech reads its name as "${short(name)}"` });
  };
  for (const el of document.querySelectorAll(CONTENT_NAMED)) {
    if (out.length >= 30) break;
    if (hasAuthorName(el) || !isVisible(el) || el.closest('[aria-hidden="true"]')) continue;
    check(el, seenText(el));
  }
  for (const el of document.querySelectorAll<HTMLInputElement>(LABELLED)) {
    if (out.length >= 30) break;
    if (!isVisible(el) && !(el.labels?.length && [...el.labels].some(isVisible))) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const labels = [...(el.labels ?? [])];
    if (!labels.length) continue;
    check(el, labels.map((l) => seenText(l, el)).join(' '));
  }
  return out;
}

const CONTEXT = 'li, p, td, th, dd, dt, [role=listitem], [role=cell], [role=gridcell], [role=row]';
const HEADING = 'h1, h2, h3, h4, h5, h6, [role=heading]';

/** The nearest heading before the link (not the one the link is in). */
function headingBefore(a: Element): string {
  const own = a.closest(HEADING);
  const all = [...document.querySelectorAll(HEADING)];
  let found = '';
  for (const h of all) {
    if (h === own || h.contains(a)) break;
    if (h.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING) found = h.textContent || '';
    else break;
  }
  return words(found).join(' ');
}

/**
 * Links with the same name and the same surrounding text (list item, paragraph, table cell,
 * and the heading above) that go to different places (WCAG 2.4.4, failure F63). Nothing
 * around them tells a visitor which is which.
 */
export function sameLinksDifferentPlaces(isVisible: (el: Element) => boolean, destination: (a: Element) => string): Found[] {
  const groups = new Map<string, { el: Element; to: string; name: string }[]>();
  for (const a of document.querySelectorAll('a[href]')) {
    const href = (a.getAttribute('href') || '').trim();
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) continue;
    if (!isVisible(a) || a.closest('[aria-hidden="true"]')) continue;
    let name = '';
    try {
      name = axe.commons.text.accessibleText(a);
    } catch {
      continue;
    }
    const nameKey = words(name).join(' ');
    if (!nameKey) continue;
    const box = a.closest(CONTEXT);
    const key = [nameKey, box ? words(box.textContent || '').join(' ') : '', headingBefore(a)].join('|');
    const list = groups.get(key) ?? [];
    list.push({ el: a, to: destination(a), name });
    groups.set(key, list);
  }
  const out: Found[] = [];
  for (const list of groups.values()) {
    const places = new Set(list.map((x) => x.to));
    if (places.size < 2) continue;
    for (const x of list) {
      if (out.length >= 30) break;
      out.push({ el: x.el, note: `"${short(x.name, 60)}" goes to ${short(x.el.getAttribute('href') || '', 100)}; ${places.size - 1 === 1 ? 'another link' : places.size - 1 + ' other links'} with the same words and the same text around ${places.size - 1 === 1 ? 'it goes' : 'them go'} somewhere else` });
    }
  }
  return out;
}
