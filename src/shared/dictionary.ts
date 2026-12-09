// The paste-in format for a site's spelling dictionary. The fix plan teaches a coding
// agent to hand words back in this format; the report's paste box reads it.
//
//   ```site-dictionary
//   # site: example.com
//   examplebrand
//   tradeword
//   ```

import type { IssueNode } from './types';

/** The site a page belongs to, e.g. "example.com" (no "www."). */
export function siteKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export const DICT_FENCE = 'site-dictionary';

/** The word a spelling finding is about (older reports only have it in the note). */
export function spellWord(n: IssueNode): string {
  return (n.word ?? n.note?.match(/^"([^"]+)"/)?.[1] ?? '').toLowerCase();
}

/** A ready-to-paste block of words for one site. */
export function dictionaryBlock(site: string, words: string[]): string {
  return ['```' + DICT_FENCE, `# site: ${site}`, ...words, '```'].join('\n');
}

/**
 * Words from pasted text. Takes a block in the format above, or plain words
 * separated by new lines, spaces or commas. Lines starting with # are skipped,
 * and so are fence lines and anything that is not a word.
 */
export function parseDictionary(text: string): string[] {
  const out = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('```') || line.startsWith('~~~')) continue;
    for (const tok of line.split(/[\s,;]+/)) {
      const w = tok.replace(/^[-*"'`(\[]+|["'`).,:;!?\]]+$/g, '').replace(/[‘’]/g, "'").toLowerCase();
      if (/^\p{L}[\p{L}'-]*$/u.test(w) && w.length >= 2 && w.length <= 40) out.add(w);
    }
  }
  return [...out];
}
