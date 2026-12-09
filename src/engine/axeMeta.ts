// The words the report uses for each axe-core rule: its title, why it matters, how to
// fix it, and the standards it belongs to. They come from axe-core's own rule list and
// from this app's own tables, never from a page that was checked.
//
// The page checker uses this for what it finds. The app also uses it to put its own words
// on findings that come back from another company's tool, which is checked in a window
// where that tool's scripts run next to the checker and could change what it says.
import axe from 'axe-core';
import type { Issue } from '../shared/types';
import { AXE_HINTS, COMMONLY_CITED } from './axeHints';
import { wcag3For } from './wcag3';

export function standardsFromTags(tags: string[]): { standards: string[]; level?: 'A' | 'AA' | 'AAA' } {
  let version = '2.0';
  let level: 'A' | 'AA' | 'AAA' | undefined;
  for (const t of tags) {
    const m = /^wcag2(\d?)(a{1,3})$/.exec(t);
    if (m) {
      version = m[1] ? '2.' + m[1] : '2.0';
      level = m[2].toUpperCase() as 'A' | 'AA' | 'AAA';
    }
  }
  const sc = tags
    .map((t) => /^wcag(\d)(\d)(\d+)$/.exec(t))
    .filter(Boolean)
    .map((m) => `${m![1]}.${m![2]}.${m![3]}`);
  const standards: string[] = sc.map((c) => `WCAG ${version} ${level ?? ''} ${c}`.replace(/\s+/g, ' '));
  if (tags.includes('section508')) standards.push('Section 508');
  if (tags.includes('EN-301-549')) standards.push('EN 301 549');
  if (tags.includes('best-practice')) standards.push('Best practice');
  return { standards, level };
}

/** Everything about a finding except where it is and how bad this one is. */
export type RuleText = Pick<Issue, 'rule' | 'category' | 'title' | 'why' | 'fix' | 'standards' | 'wcagLevel' | 'commonlyCited' | 'helpUrl' | 'source'>;

/** The report's words for one axe-core rule. `r` is the rule as axe-core describes it. */
export function axeText(r: { id: string; help: string; description: string; helpUrl: string; tags: string[] }): RuleText {
  const { standards, level } = standardsFromTags(r.tags);
  const w3 = wcag3For(r.id);
  if (w3) standards.push(w3);
  const hint = AXE_HINTS[r.id];
  return {
    rule: r.id,
    category: 'accessibility',
    title: hint?.title ?? r.help,
    why: r.description,
    fix: hint?.fix ?? 'See the notes on each element.',
    standards,
    wcagLevel: level,
    commonlyCited: COMMONLY_CITED.has(r.id) && !!level,
    helpUrl: r.helpUrl,
    source: 'axe-core',
  };
}

let all: Map<string, RuleText> | undefined;
/** The words for every axe-core rule, by rule id, straight from axe-core's rule list. */
export function axeCatalogue(): Map<string, RuleText> {
  all ??= new Map(axe.getRules().map((r) => [r.ruleId, axeText({ id: r.ruleId, help: r.help, description: r.description, helpUrl: r.helpUrl, tags: r.tags })]));
  return all;
}
