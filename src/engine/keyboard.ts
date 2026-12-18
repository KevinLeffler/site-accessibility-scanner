// Keyboard test. Runs inside the page being checked. It does not press real keys
// (that would pull focus out of the app); it works out the Tab order the browser
// would use, then fires the same focus and key events a keyboard user's browser
// fires, and looks at what the page does.
//
// Checks (WCAG 2.1.1 Keyboard, 2.1.2 No keyboard trap, 2.4.1 Bypass blocks,
// 2.4.3 Focus order, 2.4.7 Focus visible):
//  - kb-not-reachable   things that act like buttons but Tab never reaches
//  - kb-pointer-only    things that look clickable (hand cursor) but Tab never reaches (review)
//  - kb-hidden-focus    Tab lands on something you cannot see
//  - kb-hover-menu      a sub-menu that opens only on mouse hover
//  - kb-skip-broken     a "skip to content" link that goes nowhere
//  - kb-order-jump      Tab jumps far back up the page (review)
//  - kb-tab-takeover    the page takes over the Tab key outside a dialog (review)

import type { IssueNode } from '../shared/types';

type Add = (rule: string, ns: IssueNode[], kind?: 'violation' | 'review') => void;
type Nodes = (els: Iterable<Element>, note?: (el: Element) => string | undefined) => IssueNode[];

const NATIVE = 'a[href], area[href], button, input:not([type=hidden]), select, textarea, summary, iframe, [contenteditable=""], [contenteditable=true], audio[controls], video[controls]';
const WIDGET_ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem|slider|spinbutton|combobox|textbox|searchbox)$/;

function rendered(el: Element): boolean {
  if (!(el as HTMLElement).getClientRects?.().length) return false;
  const cs = getComputedStyle(el);
  if (cs.visibility === 'hidden' || cs.display === 'none') return false;
  // Inside a closed <details> (a filter group, an accordion): the browser keeps its boxes but
  // Tab does not go there. Only the <summary> of the closed one can be reached.
  for (let d = el.parentElement?.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])') ?? null) {
    const summary = [...d.children].find((c) => c.tagName === 'SUMMARY');
    if (!summary || !summary.contains(el)) return false;
  }
  // content-visibility: hidden (how browsers close <details>, and what pages use for folded parts).
  const check = (el as Element & { checkVisibility?: () => boolean }).checkVisibility;
  if (typeof check === 'function' && !check.call(el)) return false;
  return true;
}

function disabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || !!el.closest('fieldset[disabled] *:not(legend *), [inert]');
}

/** Elements the browser's Tab key would visit, in Tab order. */
export function tabOrder(): HTMLElement[] {
  const cands = [...document.querySelectorAll<HTMLElement>(NATIVE + ', [tabindex]')].filter((el) => {
    if (el.tabIndex < 0 || disabled(el) || !rendered(el)) return false;
    if (el.matches('summary') && el.parentElement?.tagName !== 'DETAILS') return false;
    if (el instanceof HTMLInputElement && el.type === 'radio' && el.name && !el.checked) {
      // Only one radio of a group is a Tab stop: the checked one, or the first.
      const group = [...document.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${CSS.escape(el.name)}"]`)].filter((r) => r.form === el.form);
      if (group.some((r) => r.checked) || group[0] !== el) return false;
    }
    return true;
  });
  const pos = cands.filter((el) => el.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex);
  return [...pos, ...cands.filter((el) => el.tabIndex === 0)];
}

/** Can a sighted person see this element where it is? (Size, place on the page, see-through, cut off.) */
function seen(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width * r.height < 4) {
    // A link around a picture can be 0x0 itself while its picture shows.
    const kid = [...el.querySelectorAll('*')].find((k) => { const b = k.getBoundingClientRect(); return b.width * b.height >= 4; });
    if (!kid) return false;
    return seen(kid);
  }
  const de = document.documentElement;
  const x = r.left + scrollX, y = r.top + scrollY;
  if (x + r.width <= 0 || y + r.height <= 0 || x >= Math.max(de.scrollWidth, innerWidth)) return false;
  let box = { l: r.left, t: r.top, r: r.right, b: r.bottom };
  for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
    const cs = getComputedStyle(a);
    if (parseFloat(cs.opacity) === 0) return false;
    if (/^(rect\(0|rect\(1px)/.test(cs.clip) || /inset\(50%|circle\(0/.test(cs.clipPath)) return false;
    // A box that scrolls (auto, scroll) brings the focused element into view by itself, as a
    // row of thumbnails does. Only a box that cuts its content off for good hides it.
    const cutX = /hidden|clip/.test(cs.overflowX), cutY = /hidden|clip/.test(cs.overflowY);
    if (a !== el && (cutX || cutY)) {
      const p = a.getBoundingClientRect();
      box = { l: cutX ? Math.max(box.l, p.left) : box.l, t: cutY ? Math.max(box.t, p.top) : box.t, r: cutX ? Math.min(box.r, p.right) : box.r, b: cutY ? Math.min(box.b, p.bottom) : box.b };
      if ((box.r - box.l) * (box.b - box.t) < 4 && cs.position !== 'fixed') return false;
    }
    if (cs.position === 'fixed') break;
  }
  return true;
}

const fire = (el: Element, type: string) => {
  try {
    el.dispatchEvent(new FocusEvent(type, { bubbles: type !== 'focus' && type !== 'blur', cancelable: true }));
  } catch {
    /* the page's own handler threw: ignore */
  }
};

/** Shows what the page does when this element gets keyboard focus, then undoes it. */
function withFocus<T>(el: Element, fn: () => T): T {
  fire(el, 'focus');
  fire(el, 'focusin');
  try {
    return fn();
  } finally {
    fire(el, 'blur');
    fire(el, 'focusout');
  }
}

export function keyboardChecks(add: Add, nodes: Nodes, focusRuleMatch: (el: Element) => boolean): { stops: number } {
  const order = tabOrder();
  const inOrder = new Set<Element>(order);
  const focusableIn = (el: Element) => inOrder.has(el) || [...inOrder].some((f) => el.contains(f) || f.contains(el));
  const label = (el: Element) => ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim().slice(0, 50);

  // 1. Acts like a button (role or click handler in the HTML) but Tab never reaches it.
  const fake = [...document.querySelectorAll('[role], [data-fs-onclick]')].filter((el) => {
    if (el.matches(NATIVE) || !rendered(el) || disabled(el) || el.closest('[aria-hidden=true]')) return false;
    const role = (el.getAttribute('role') || '').trim().split(/\s+/)[0];
    const acts = WIDGET_ROLES.test(role) || (el.hasAttribute('data-fs-onclick') && !role);
    if (!acts) return false;
    if (role === 'option' || role === 'treeitem' || role === 'menuitem' || role === 'tab' || role === 'radio') {
      // In composite widgets only one item needs to be a Tab stop (arrow keys move inside).
      const box = el.closest('[role=listbox], [role=tree], [role=menu], [role=menubar], [role=tablist], [role=radiogroup], [role=grid]');
      if (box && focusableIn(box)) return false;
    }
    return (el as HTMLElement).tabIndex < 0 && !focusableIn(el);
  });
  add('kb-not-reachable', nodes(fake, (el) => {
    const role = el.getAttribute('role');
    return role ? `Has role="${role}" but no tabindex, so Tab skips it.` : 'Has a click handler in the HTML but Tab skips it.';
  }));

  // 2. Hand cursor but not reachable (review: the click may be handled by something reachable).
  const pointer = [...document.querySelectorAll('div, span, li, img, p, td, i, svg, section, article, h1, h2, h3, h4, h5, h6')].filter((el) => {
    if (!rendered(el) || fake.includes(el) || el.closest('a[href], button, label, summary, [role=button], [role=link], [aria-hidden=true]')) return false;
    if (getComputedStyle(el).cursor !== 'pointer') return false;
    const parent = el.parentElement;
    if (parent && getComputedStyle(parent).cursor === 'pointer') return false; // report only where the hand cursor starts
    const r = el.getBoundingClientRect();
    if (r.width * r.height < 16) return false;
    return !focusableIn(el);
  });
  add('kb-pointer-only', nodes(pointer.slice(0, 40), () => 'Shows a hand cursor (clickable) but Tab never reaches it or anything inside it.'), 'review');

  // 3. Tab lands on something nobody can see (and the page does not show it on focus).
  const hidden: Element[] = [];
  const skipped = new Set<Element>();
  for (const el of order.slice(0, 600)) {
    if (seen(el)) continue;
    // A radio button or tick box that is hidden on purpose while its label is drawn as the
    // button (size and colour pills): focus shows on the label. The label stands for it.
    if (el instanceof HTMLInputElement && /^(radio|checkbox)$/.test(el.type) && [...(el.labels ?? [])].some((l) => seen(l))) continue;
    if (focusRuleMatch(el)) continue; // the page's :focus styles may bring it into view (skip links)
    if (withFocus(el, () => seen(el))) continue; // the page's own code shows it on focus
    hidden.push(el);
    skipped.add(el);
  }
  // A whole hidden menu is one problem: report the first stop inside each hidden block.
  const groups = new Map<Element, Element>();
  for (const el of hidden) {
    const box = el.closest('nav, ul, ol, [role=menu], [role=dialog], dialog, aside, form, section, header, footer') ?? el;
    if (!groups.has(box)) groups.set(box, el);
  }
  add('kb-hidden-focus', nodes(groups.values(), (el) => {
    const box = [...groups.entries()].find(([, v]) => v === el)?.[0];
    const n = box ? hidden.filter((h) => box.contains(h)).length : 1;
    return `Tab stops here but it is not visible${label(el) ? ` ("${label(el)}")` : ''}.${n > 1 ? ` ${n} hidden Tab stops in this block.` : ''}`;
  }));

  // 4. Sub-menus that open only on mouse hover.
  const hoverMenus: Element[] = [];
  for (const li of document.querySelectorAll('nav li, header li, [role=navigation] li, [role=menubar] > *')) {
    const sub = li.querySelector(':scope > ul, :scope > div, :scope > [role=menu]');
    if (!sub || !rendered(li) || !sub.querySelector('a[href]')) continue;
    if (rendered(sub) && [...sub.querySelectorAll('a[href]')].some(seen)) continue; // already open
    if (li.querySelector(':scope > button, :scope > [aria-expanded], :scope > * > button, :scope > * > [aria-expanded]')) continue; // has a keyboard toggle
    const opener = li.querySelector<HTMLElement>(':scope > a[href], :scope > * > a[href], :scope > button');
    if (!opener) continue;
    const opens = withFocus(opener, () => rendered(sub) && [...sub.querySelectorAll('a[href]')].some(seen));
    if (opens || focusRuleMatch(sub) || li.matches(':focus-within')) continue;
    if (sub.querySelector('a[href]') && [...sub.querySelectorAll('a[href]')].every((a) => !inOrder.has(a) || skipped.has(a))) hoverMenus.push(li);
  }
  add('kb-hover-menu', nodes(hoverMenus, (li) => `The menu under "${label(li.querySelector('a, button') ?? li)}" does not open from the keyboard.`));

  // 5. Skip link that goes nowhere.
  const skip = order.slice(0, 5).filter((el) => el instanceof HTMLAnchorElement && /^#./.test(el.getAttribute('href') || '') && /skip|jump|main content|to content/i.test(label(el) || el.textContent || ''));
  const brokenSkip = skip.filter((a) => {
    const id = decodeURIComponent((a.getAttribute('href') || '').slice(1));
    return !document.getElementById(id) && !document.getElementsByName(id).length;
  });
  add('kb-skip-broken', nodes(brokenSkip, (a) => `Points to ${a.getAttribute('href')}, which is not on the page.`));

  // 6. Tab jumps far back up the page (visible stops only; fixed headers do not count).
  const viewH = 600; // a jump of more than about one laptop screen
  const jumps: Element[] = [];
  const notes = new Map<Element, string>();
  let prev: { el: Element; y: number; x: number } | null = null;
  for (const el of order.slice(0, 600)) {
    if (skipped.has(el) || !seen(el)) continue;
    let fixed = false;
    for (let a: Element | null = el; a; a = a.parentElement) if (/fixed|sticky/.test(getComputedStyle(a).position)) { fixed = true; break; }
    if (fixed) continue;
    const y = el.getBoundingClientRect().top + scrollY;
    const x = el.getBoundingClientRect().left + scrollX;
    // Moving up into the next column of a grid of cards is normal reading order; only same-column jumps count.
    if (prev && prev.y - y > viewH && x < prev.x + 50) {
      jumps.push(el);
      notes.set(el, `Comes right after "${label(prev.el) || prev.el.tagName.toLowerCase()}" in Tab order but sits ${Math.round(prev.y - y)}px higher on the page.`);
    }
    prev = { el, y, x };
  }
  add('kb-order-jump', nodes(jumps, (el) => notes.get(el)), 'review');

  // 7. The page takes over the Tab key (outside a dialog, where that is expected).
  const taken: Element[] = [];
  for (const el of order.slice(0, 300)) {
    if (el.closest('dialog, [role=dialog], [role=alertdialog], [aria-modal=true]')) continue;
    const ev = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true });
    try {
      el.dispatchEvent(ev);
    } catch {
      continue;
    }
    if (ev.defaultPrevented) taken.push(el);
    if (taken.length >= 10) break;
  }
  add('kb-tab-takeover', nodes(taken, () => 'The page cancels the Tab key here, so the browser cannot move to the next item.'), 'review');

  return { stops: order.length };
}
