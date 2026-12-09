import { frameHostOf } from './vendor';
import { DISCLAIMER } from './disclaimer';
import { DICT_FENCE, dictionaryBlock, siteKey, spellWord } from './dictionary';
import type { Category, Report, Severity } from './types';
import { CATEGORY_INFO, SEVERITY_INFO, standardText } from './types';
import { byLevel, groupProblems, LEVEL_RANK, overallScore, scoreCategories, siteName, targetLevel as targetOf } from './report';

const targetLevel = (r: Report) => targetOf(r.settings);

export interface FixPlanOptions {
  categories?: Category[];
  minSeverity?: Severity;
  includeReview?: boolean;
  maxExamples?: number;
  /** The plan goes out with the full list file (FULL_LIST_FILE) next to it. */
  fullList?: boolean;
}

/** Places shown in full per problem in the plan. Review items show fewer. */
const MAX_EXAMPLES = 8;
const MAX_REVIEW_EXAMPLES = 5;

/** The problems a plan covers with these options, in plan order and numbered. */
function planProblems(report: Report, opts: FixPlanOptions) {
  const minRank = SEVERITY_INFO[opts.minSeverity ?? 'minor'].rank;
  const cats = new Set(opts.categories ?? report.settings.categories);
  const all = groupProblems(report);
  const problems = all.filter((p) => cats.has(p.category) && SEVERITY_INFO[p.severity].rank <= minRank);
  const fixes = problems.filter((p) => p.kind === 'violation');
  const reviews = opts.includeReview === false ? [] : problems.filter((p) => p.kind === 'review');
  const max = opts.maxExamples ?? MAX_EXAMPLES;
  const ordered = [
    ...byLevel(fixes).flatMap((g) => g.items).map((p) => ({ p, max })),
    ...reviews.map((p) => ({ p, max: Math.min(max, MAX_REVIEW_EXAMPLES) })),
  ].map((x, i) => ({ ...x, n: i + 1 }));
  return { all, cats, problems, fixes, reviews, ordered };
}

/** How many problems have more places than the plan can show. 0 means the plan alone is complete. */
export function planCut(report: Report, opts: FixPlanOptions = {}): number {
  return planProblems(report, opts).ordered.filter(({ p, max }) => p.elements.length > max).length;
}

/** The second file of the fix package: every place of every problem in the plan. */
export const FULL_LIST_FILE = 'ACCESSIBILITY-FIXES-ALL.json';

/**
 * Every place of every problem, for the coding agent. One place per line, so an
 * agent can read it in parts and search it. Numbers match the fix plan.
 */
export function toFullList(report: Report, opts: FixPlanOptions = {}): string {
  const { ordered } = planProblems(report, opts);
  const J = JSON.stringify;
  const out: string[] = [];
  out.push('{');
  out.push(`"about": ${J(`Every place each problem was found on ${siteName(report)}. Goes with ${FIX_PLAN_FILE}: the problem numbers match. Each place is one line.`)},`);
  out.push(`"created": ${J(report.createdAt)},`);
  out.push('"problems": [');
  ordered.forEach(({ p, n }, i) => {
    const head = {
      n,
      title: p.title,
      rule: p.rule,
      priority: SEVERITY_INFO[p.severity].label,
      wcagLevel: p.wcagLevel ?? null,
      type: p.kind === 'review' ? 'needs manual review' : 'fix',
      howToFix: p.fix,
      placeCount: p.elements.length,
    };
    out.push(J(head).slice(0, -1) + ', "places": [');
    p.elements.forEach((el, k) => {
      const many = el.pages.length > 20;
      const place = {
        selector: el.node.selector,
        html: el.node.html,
        ...(el.node.note ? { note: el.node.note } : {}),
        pageCount: el.pages.length,
        pages: many ? el.pages.slice(0, 5) : el.pages,
        ...(many ? { sharedTemplate: true } : {}),
      };
      out.push(J(place) + (k < p.elements.length - 1 ? ',' : ''));
    });
    out.push(']}' + (i < ordered.length - 1 ? ',' : ''));
  });
  out.push(']');
  out.push('}');
  return out.join('\n') + '\n';
}


/** How one problem relates to the owner's target, for the agent. */
function levelNote(level: 'A' | 'AA' | 'AAA' | undefined, category: Category, target: 'A' | 'AA' | 'AAA'): string {
  if (!level) return category === 'accessibility' ? 'Best practice (not a WCAG requirement). Fix it if visitors cannot see the change; otherwise propose it under "Best practice"' : 'Not a WCAG requirement (general website fix)';
  if (LEVEL_RANK[level] > LEVEL_RANK[target]) return `WCAG ${level}: beyond the owner's target (${target}). Still in scope: fix it if visitors cannot see the change; otherwise propose it under "Level ${level}" and wait`;
  return `WCAG ${level}: part of the owner's target (${target})`;
}

/** The file name we tell people (and agents) to use. */
export const FIX_PLAN_FILE = 'ACCESSIBILITY-FIXES.md';

/** Short prompt to paste into Claude Code (or another coding agent). */
export function agentPrompt(report: Report, fullList = false): string {
  return [
    `Read ${FIX_PLAN_FILE} in this project.${fullList ? ` It shows a few examples per problem; ${FULL_LIST_FILE} next to it lists every place. Work through every place in that file, not only the examples.` : ''} The plan is an automated scan of ${siteName(report)} for accessibility (${standardText(report.settings)} / ADA) and general website problems.`,
    'For each issue, find the template, component or source file that produces the HTML shown (the pages may be built from shared layouts, so fix the shared source once instead of the generated output).',
    `Each issue says its WCAG level: A (the minimum), AA (the usual legal target: ADA settlements and US rules use WCAG 2.1 AA), AAA (extra) or best practice. My main target is level ${targetLevel(report)}, but the whole list is in scope: every problem fixed lowers the error count.`,
    'Work in two passes. Pass 1: make every fix a visitor cannot see, at every level, without asking (labels, alt text, ARIA, page language, link and code fixes). Work from "Critical" down.',
    'Pass 2: anything a visitor could see (colours, sizes, spacing, layout, wording, images, new or removed content) needs my yes first. Give me ONE list of the visible changes you propose, grouped under the headings "Level A", "Level AA", "Level AAA" and "Best practice". For each: what changes, old value -> new value, why, and where (for example "link colour #8a8a8a -> #6b6b6b: AA contrast needs 4.5:1, now 3.2:1, site footer"). Say which groups my target needs and which are optional. Then stop and wait. I will tell you which groups or items to do.',
    'For each visible change, show me how the real page will look at full width, before and after, not only a cut-out sample, and say what else moves (alignment, empty space, other elements).',
    'Prefer the smallest visible change that meets each level. After any visible change, check the changed pages on a wide screen and on a phone against how they looked before. If a page looks unbalanced or broken (a big empty area, text no longer lined up with headings or images), fix it or undo it and tell me.',
    'Do not delete content to make an error go away.',
    'When done, give me a short list of what you changed, and anything you could not fix or that needs my decision (alt text wording, PDFs, captions).',
  ].join('\n');
}

export function toMarkdown(report: Report, opts: FixPlanOptions = {}): string {
  const { all, cats, problems, fixes, reviews, ordered } = planProblems(report, opts);
  const scores = scoreCategories(report, all);
  const full = !!opts.fullList;
  const okPages = report.pages.filter((p) => !p.error);
  const failed = report.pages.filter((p) => p.error);
  const L: string[] = [];

  L.push(`# Website fix plan: ${siteName(report)}`);
  L.push('');
  L.push(`Generated by ${report.tool} on ${new Date(report.createdAt).toLocaleString()} from ${report.source.mode === 'cli' ? 'the command-line scanner' : report.source.mode === 'bookmarklet' ? 'the bookmark button' : 'the web app'}.`);
  L.push(`Pages scanned: ${okPages.length}${failed.length ? ` (${failed.length} could not be loaded)` : ''}. Standard: ${standardText(report.settings)}. ${okPages.length ? `Overall score: ${overallScore(scores)}/100.` : `No page could be checked (${failed[0]?.error ?? 'no answer'}), so there is no score and nothing below to fix. This is not a clean result.`}`);
  L.push('');
  L.push('## Instructions for the coding agent');
  L.push('');
  L.push('You are fixing the source code of the website described below.');
  L.push('');
  const target = targetLevel(report);
  L.push(`1. Work top to bottom. Issues are sorted by priority: **Critical**, **High**, **Medium**, **Low**. The owner's target is **WCAG level ${target}** (see **WCAG levels** below): each issue says its level.`);
  L.push('2. Each issue lists distinct elements: a CSS selector, an HTML snippet and the pages it is on. Use them to find the template, component or file that produces that HTML. Many sites build pages from shared layouts (header, footer, product card): fix the shared source once.');
  L.push('3. Fix the cause, not the symptom. Do not hide elements, delete content or add `aria-hidden` just to silence a check.');
  L.push('4. **Every level is in scope**, including AAA and best practices: each fix lowers the error count. Work in two passes:');
  L.push('   - **Pass 1, no need to ask:** make every fix a visitor cannot see, at every level (form labels, alt text, ARIA, page language, link and code fixes).');
  L.push('   - **Pass 2, ask first:** for anything a visitor could see (colours, font sizes, spacing, layout, wording, images, adding or removing content), give the owner ONE list of proposed changes grouped under the headings **Level A**, **Level AA**, **Level AAA** and **Best practice**. For each: what changes, the old value, the new value, why, and where (for example "link colour #8a8a8a -> #6b6b6b: AA contrast needs 4.5:1, now 3.2:1, site footer"). Say which groups the target level needs and which are optional. Then stop and wait, and make only what the owner approves. Prefer the smallest visible change that meets each level.');
  L.push('   - **Show the real result.** For each visible change, show how the real page will look, at full width, before and after (a screenshot or a preview of the whole section), not only a cut-out sample. Say what else moves: alignment, empty space, other elements. The owner decides from that picture, so it must match what you will build.');
  L.push('   - **Check after every visible change.** Look at the changed pages on a wide screen and on a phone, and compare them with before. If the page looks unbalanced or broken (a big empty area, text no longer lined up with headings or images, things overlapping or cut off), fix it or undo it, and tell the owner.');
  L.push('5. For alt text, describe what the image shows or does. If an image is only decoration, use `alt=""`. If you cannot tell what an image shows, write a TODO and list it for the owner.');
  L.push('6. Items under **Needs manual review** cannot be confirmed by a tool. Make a sensible fix where possible and list the rest for the owner.');
  L.push("7. **Another company's code is not yours to change.** A place marked \"another company's code\" (a style file loaded from another website, or a tool in a frame: its selector has `>>` in it, the frame first, then the element inside the tool) is not in this site's source. Change nothing for it. List those places for the owner: the report in the app has a ready-made email for each company. If the owner decides to replace the tool, that is a new task.");
  L.push('8. When finished, summarise what you changed and what is left. The owner will re-scan to confirm.');
  if (full) L.push(`9. **This plan shows up to ${MAX_EXAMPLES} places per problem.** \`${FULL_LIST_FILE}\`, next to this file, lists every place, one per line, with the same problem numbers. Where a problem says "more in the full list", work through all its places in that file.`);
  if (problems.some((p) => p.rule === 'use-spelling')) L.push(`${full ? 10 : 9}. Spelling: see the **Spelling** section near the end. Typo fixes change what visitors read, so list the real typos and ask the owner before fixing them; hand correct words back to the owner in the dictionary block it describes.`);
  L.push('');
  L.push('## WCAG levels');
  L.push('');
  L.push('WCAG has three levels. Each one includes the one before it.');
  L.push('');
  L.push('- **A**: the minimum. Without it, some people cannot use the site at all (for example images with no text alternative, forms with no labels, things a keyboard cannot reach).');
  L.push('- **AA**: the usual legal target. ADA demand letters, settlements and the US rules for government sites use WCAG 2.1 level AA. Example: normal text needs a contrast ratio of at least 4.5:1, large text 3:1.');
  L.push('- **AAA**: extra. The W3C says AAA is not a requirement for whole sites, because some of it cannot be met for all content. Example: normal text needs 7:1 contrast, which often means changing brand colours.');
  L.push('- **Best practice**: good to do, not part of WCAG.');
  L.push('');
  L.push(`**The owner's main target for this site is level ${target}.** Problems above it are listed as Low priority, but they are still in scope: many AAA and best-practice fixes cost nothing and visitors never see them (for example link purpose, page structure, labels), and every fix lowers the error count that demand letters point to. Fix those freely. Visible changes at any level wait for the owner's yes (instruction 4).`);
  L.push('');
  L.push('## Summary');
  L.push('');
  L.push('| Area | Score | Critical | High | Medium | Low | Manual review |');
  L.push('|---|---|---|---|---|---|---|');
  for (const s of scores.filter((x) => x.enabled && cats.has(x.category))) {
    L.push(`| ${s.label} | ${s.score} (${s.grade}) | ${s.counts.critical} | ${s.counts.serious} | ${s.counts.moderate} | ${s.counts.minor} | ${s.review} |`);
  }
  L.push('');
  L.push('Counts are elements found, not problem types.');
  L.push('');

  if (!fixes.length) {
    L.push('## Issues to fix');
    L.push('');
    L.push('No automatic failures were found with these settings.');
    L.push('');
  } else {
    L.push(`## Issues to fix (${fixes.length})`);
    L.push('');
    L.push('Grouped by WCAG level. Inside each group, highest priority first. A level-AAA problem can still be High priority: the level says how strict the rule is, the priority says how much it hurts visitors.');
    L.push('');
    const num = new Map(ordered.map((o) => [o.p, o]));
    for (const g of byLevel(fixes)) {
      const mine = (g.id === 'A' || g.id === 'AA' || g.id === 'AAA') && LEVEL_RANK[g.id] <= LEVEL_RANK[target];
      L.push(`### ${g.title} (${g.items.length})${mine ? ": part of the owner's target" : ''}`);
      L.push('');
      L.push(g.blurb);
      L.push('');
      for (const p of g.items) L.push(...problemBlock(p, num.get(p)!.n, num.get(p)!.max));
    }
  }
  if (reviews.length) {
    L.push(`## Needs manual review (${reviews.length})`);
    L.push('');
    L.push('A tool cannot decide these on its own. Look at each one; fix it if it is a real problem.');
    L.push('');
    for (const o of ordered.slice(fixes.length)) L.push(...problemBlock(o.p, o.n, o.max));
  }
  const spell = problems.find((p) => p.rule === 'use-spelling');
  if (spell) L.push(...spellingSection(spell));
  if (failed.length) {
    L.push('## Pages that could not be scanned');
    L.push('');
    for (const p of failed) L.push(`- ${p.url}: ${p.error}`);
    L.push('');
  }
  L.push('## Limits of this scan');
  L.push('');
  L.push('Automated tools find roughly a third of accessibility problems. After fixing, also test with a keyboard only (Tab, Shift+Tab, Enter, Space, Esc) and with a screen reader (NVDA on Windows, VoiceOver on Mac/iPhone). ');
  L.push('');
  const kbPages = okPages.filter((p) => p.stats.tabStops !== undefined);
  if (kbPages.length) {
    const layouts = new Set(okPages.map((p) => p.layout));
    const kbLayouts = new Set(kbPages.map((p) => p.layout));
    L.push(`Keyboard test: run on ${kbPages.length} page${kbPages.length === 1 ? '' : 's'}, covering ${kbLayouts.size} of ${layouts.size} page layout${layouts.size === 1 ? '' : 's'}. Pages built from the same layout share its keyboard problems: fix the shared template.`);
    L.push('');
  }
  L.push('**No guarantee.** ' + DISCLAIMER);
  L.push('');
  L.push(full
    ? `Every place of every problem: \`${FULL_LIST_FILE}\`.`
    : ordered.some(({ p, max }) => p.elements.length > max)
      ? `Some problems have more places than this plan shows. For every place, save the "fix package" in Site Accessibility Scanner (Fix with AI): it adds \`${FULL_LIST_FILE}\`.`
      : 'This plan lists every place the scan found.');
  L.push('');
  return L.join('\n');

  function spellingSection(p: ReturnType<typeof groupProblems>[number]): string[] {
    const site = siteKey(report.pages[0]?.url ?? '') || siteName(report);
    const words = new Map<string, { pages: Set<string>; note: string }>();
    for (const pg of p.pages)
      for (const n of pg.nodes) {
        const w = spellWord(n);
        if (!w) continue;
        const e = words.get(w) ?? { pages: new Set<string>(), note: n.note ?? '' };
        e.pages.add(pg.url);
        words.set(w, e);
      }
    const list = [...words.entries()].sort((a, b) => b[1].pages.size - a[1].pages.size || a[0].localeCompare(b[0]));
    const S: string[] = [];
    S.push(`## Spelling (${list.length} word${list.length === 1 ? '' : 's'})`);
    S.push('');
    S.push('The spelling check flagged these words. Many will be names, brands or trade words that are spelled right.');
    S.push('');
    S.push('1. For each word, decide: a real mistake, or spelled right for this site.');
    S.push('2. Show the owner the real mistakes and your corrections, and wait for a yes. Then fix them in the site source (every page it is on). Do not change brand names, product names, people\'s names or trade terms.');
    S.push(`3. When you are done, tell the owner which words are spelled right and should be added to the scanner's dictionary for ${site}. Give them as ONE fenced block in exactly this format, one lowercase word per line, nothing else inside it:`);
    S.push('');
    S.push('````');
    S.push(dictionaryBlock(site, ['firstword', 'secondword']));
    S.push('````');
    S.push('');
    S.push(`   The owner pastes that block into the scanner (Scan options, "Spelling: words that are right"). The fence name must be \`${DICT_FENCE}\`. Leave out any word you fixed.`);
    S.push('');
    S.push('| Word | Pages | Example page | Suggestions |');
    S.push('|---|---|---|---|');
    for (const [w, e] of list) {
      const sug = e.note.match(/did you mean (.*)\?$/)?.[1] ?? '';
      S.push(`| ${w} | ${e.pages.size} | ${[...e.pages][0]} | ${sug.replace(/\|/g, '/')} |`);
    }
    S.push('');
    S.push('Only the first 25 flagged words per page are listed. Re-scan after fixing to see any more.');
    S.push('');
    return S;
  }

  function problemBlock(p: ReturnType<typeof groupProblems>[number], n: number, max: number): string[] {
    const B: string[] = [];
    const sev = SEVERITY_INFO[p.severity].label;
    const tags = [CATEGORY_INFO[p.category].label, ...p.standards].filter(Boolean).join(' | ');
    B.push(`#### ${n}. [${sev}]${p.wcagLevel ? ` [WCAG ${p.wcagLevel}]` : ''} ${p.title}`);
    B.push('');
    B.push(`- **Rule:** \`${p.rule}\` (${p.source})${p.commonlyCited ? ' | often cited in ADA demand letters' : ''}`);
    B.push(`- **Area / standard:** ${tags}`);
    B.push(`- **WCAG level:** ${levelNote(p.wcagLevel, p.category, targetLevel(report))}`);
    B.push(`- **Found:** ${p.elements.length} distinct element${p.elements.length === 1 ? '' : 's'} (${p.count} in total) on ${p.pages.length} page${p.pages.length === 1 ? '' : 's'}`);
    B.push(`- **Why it matters:** ${p.why}`);
    B.push(`- **How to fix:** ${p.fix}`);
    if (p.helpUrl) B.push(`- **Reference:** ${p.helpUrl}`);
    B.push('');
    // One entry per distinct element. Elements found on many pages come from a
    // shared template (header, footer, product card): fixing it once fixes them all.
    // The site's own places come first: they are the ones this plan is for.
    const theirs = (e: (typeof p.elements)[number]) => (frameHostOf(e.node.note) || p.rule === 'std-css-other-company' ? 1 : 0);
    const els = [...p.elements].sort((a, b) => theirs(a) - theirs(b)).slice(0, max);
    for (const el of els) {
      const node = el.node;
      const many = el.pages.length > 1;
      if (theirs(el)) B.push("- **Another company's code: change nothing here, list it for the owner.**");
      B.push(`- \`${node.selector.replace(/`/g, "'")}\`${node.note ? ` -- ${node.note.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
      if (node.html) {
        B.push('');
        B.push('  ```html');
        B.push('  ' + node.html.replace(/\s+/g, ' ').slice(0, 300));
        B.push('  ```');
      }
      B.push(
        many
          ? `  On ${el.pages.length} pages (shared template: fix it once in the source), e.g. ${el.pages.slice(0, 3).join(', ')}`
          : `  Page: ${el.pages[0]}`,
      );
      B.push('');
    }
    if (p.elements.length > els.length) {
      const rest = p.elements.slice(els.length);
      const restPages = new Set(rest.flatMap((e) => e.pages));
      B.push(`...and ${rest.length} more distinct element${rest.length === 1 ? '' : 's'} on ${restPages.size} page${restPages.size === 1 ? '' : 's'}, all the same kind of problem. Examples: ${[...restPages].slice(0, 10).join(', ')}${restPages.size > 10 ? ', ...' : ''}. ${full ? `More in the full list: every place is under problem ${n} in \`${FULL_LIST_FILE}\`.` : `The fix package (\`${FULL_LIST_FILE}\`) lists every one.`}`);
      B.push('');
    }
    return B;
  }
}

export function toCsv(report: Report): string {
  const rows: string[][] = [['priority', 'kind', 'area', 'rule', 'title', 'standards', 'page', 'selector', 'html', 'note']];
  for (const page of report.pages)
    for (const i of page.issues)
      for (const n of i.nodes.length ? i.nodes : [{ selector: '', html: '', note: '' }])
        rows.push([SEVERITY_INFO[i.severity].label, i.kind, CATEGORY_INFO[i.category].label, i.rule, i.title, i.standards.join('; '), page.url, n.selector, n.html, n.note ?? '']);
  return rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""').replace(/\r?\n/g, ' ') + '"').join(',')).join('\r\n');
}
