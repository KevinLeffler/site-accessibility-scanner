// Per-site spelling dictionary: words the user said are spelled right for one site
// (shop names, trade words). Kept on this computer, one list per site.

import type { Report } from '../shared/types';
import { siteKey, spellWord } from '../shared/dictionary';
export { siteKey, spellWord };

const PREFIX = 'sitescan.words.';
const EVENT = 'sitescan-words';


export function siteWords(site: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(PREFIX + site) || '[]');
  } catch {
    return [];
  }
}

function save(site: string, words: string[]) {
  try {
    localStorage.setItem(PREFIX + site, JSON.stringify([...new Set(words)].sort()));
  } catch {
    /* storage full: nothing to do */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Every site that has its own word list, A to Z. */
export function sitesWithWords(): string[] {
  const out: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(PREFIX) && siteWords(k.slice(PREFIX.length)).length) out.push(k.slice(PREFIX.length));
  }
  return out.sort();
}

export function addSiteWords(site: string, words: string[]) {
  save(site, [...siteWords(site), ...words.map((w) => w.toLowerCase())]);
}

export function removeSiteWord(site: string, word: string) {
  save(site, siteWords(site).filter((w) => w !== word));
}

/** Calls back whenever any site list changes. Returns the unsubscribe function. */
export function onSiteWords(cb: () => void): () => void {
  window.addEventListener(EVENT, cb);
  return () => window.removeEventListener(EVENT, cb);
}


/** The report with spelling findings for words in the site's list taken out. */
export function withoutSiteWords(report: Report): Report {
  const site = siteKey(report.pages[0]?.url ?? '');
  const ok = new Set(siteWords(site));
  if (!ok.size) return report;
  return {
    ...report,
    pages: report.pages.map((pg) => ({
      ...pg,
      issues: pg.issues
        .map((i) => (i.rule === 'use-spelling' ? { ...i, nodes: i.nodes.filter((n) => !ok.has(spellWord(n))) } : i))
        .filter((i) => i.rule !== 'use-spelling' || i.nodes.length > 0),
    })),
  };
}
