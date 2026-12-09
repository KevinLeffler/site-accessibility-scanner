// Spelling check of a page's visible words. The English dictionary (Hunspell en_US,
// MIT/BSD) is loaded only the first time it is needed.

import type { Issue, PageResult } from '../shared/types';
import { ruleIssue } from '../shared/report';
import { siteKey, siteWords } from './sitewords';

type Checker = { correct: (w: string) => boolean; suggest: (w: string) => string[] };
let checker: Promise<Checker | null> | null = null;

// Everyday web and business words the dictionary does not know.
const EXTRA = 'website websites webpage email emails ecommerce online offline login logout signup checkout homepage blog blogs blogging app apps faq faqs wifi url urls inbox username usernames dropdown popup popups checkbox signin wishlist subtotal giftcard giftcards podcast podcasts livestream hashtag hashtags smartphone smartphones toolbar timeline workflow workflows onboarding unsubscribe preorder preorders restock restocked eco walkthrough http https www amongst positivity'.split(' ');

function load(): Promise<Checker | null> {
  checker ??= (async () => {
    try {
      const [{ default: nspell }, aff, dic] = await Promise.all([
        import('nspell'),
        import('../../node_modules/dictionary-en/index.aff?raw'),
        import('../../node_modules/dictionary-en/index.dic?raw'),
      ]);
      const s = nspell(aff.default, dic.default);
      for (const w of EXTRA) s.add(w);
      return s as Checker;
    } catch {
      return null;
    }
  })();
  return checker;
}

// Word endings the dictionary does not always list ("bouldering", "responders").
const ENDINGS = ['ings', 'ing', 'ers', 'er', 'ed', 'es', 's', 'ly', 'ness', 'able', 'ment', 'ments'];

/**
 * True when the word is a known word plus a normal ending, for example
 * boulder + ing, respond + er + s, hike + ers. Misspellings still fail,
 * because their stem is not a word either.
 */
function knownStem(w: string, known: (x: string) => boolean, depth = 0): boolean {
  if (depth > 1 || w.length < 6) return false;
  for (const end of ENDINGS) {
    if (!w.endsWith(end) || w.length - end.length < 3) continue;
    const stem = w.slice(0, -end.length);
    const tries = [stem, stem + 'e'];
    if (/([b-df-hj-np-tv-z])\1$/.test(stem)) tries.push(stem.slice(0, -1)); // running -> run
    if (stem.endsWith('i')) tries.push(stem.slice(0, -1) + 'y'); // supplies -> supply
    for (const t of tries) if (known(t) || knownStem(t, known, depth + 1)) return true;
  }
  return false;
}

/** Adds a "possible spelling mistakes" problem to the page and drops the word list. */
export async function spellCheck(page: PageResult): Promise<void> {
  const words = page.words;
  delete page.words;
  if (!words?.length) return;
  const s = await load();
  if (!s) return;
  const ok = new Set(siteWords(siteKey(page.url)));
  const known = (x: string) => s.correct(x) || s.correct(x[0].toUpperCase() + x.slice(1));
  const bad = words.filter(({ w }) => !ok.has(w) && !known(w) && !knownStem(w, known));
  if (!bad.length) return;
  const issue: Issue = ruleIssue(
    'use-spelling',
    bad.slice(0, 25).map(({ w, sel, ctx }) => {
      const sug = s.suggest(w).slice(0, 3);
      return { selector: sel, html: ctx, word: w, note: `"${w}"${sug.length ? ' - did you mean ' + sug.map((x) => `"${x}"`).join(' or ') + '?' : ''}` };
    }),
  );
  page.issues.push(issue);
}
