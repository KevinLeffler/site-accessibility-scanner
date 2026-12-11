// The words a coding agent gets: the short prompt, the "Instructions for the coding agent"
// in the fix plan, and the full list of places.
// - the prompt is short, says where the files are, and puts three safety rules first;
// - the rules live in the plan file, which also says "check before you fix" and "work on a copy";
// - nothing tells the agent to chase a lower count;
// - every place in the full list says where the fix most likely is.
// Needs no server and no build: it bundles the source files it checks.
import { rolldown } from 'rolldown';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { here, want, done } from './lib.mjs';

const out = mkdtempSync(join(tmpdir(), 'sitescan-prompt-'));
const bundle = await rolldown({ input: { markdown: resolve(here, '..', 'src', 'shared', 'markdown.ts'), report: resolve(here, '..', 'src', 'shared', 'report.ts') }, logLevel: 'silent' });
await bundle.write({ dir: out, format: 'esm' });
const { agentPrompt, toMarkdown, toFullList } = await import(pathToFileURL(join(out, 'markdown.js')).href);
const { makeReport, finalizeReport } = await import(pathToFileURL(join(out, 'report.js')).href);

try {
  // A made-up site: one problem on 12 pages (shared code), one on a single page (content).
  const settings = { maxPages: 0, wcagLevel: 'AA', standard: 'wcag22', speed: 1, categories: ['accessibility', 'links', 'search', 'standards', 'compatibility', 'usability', 'privacy', 'ai'], bestPractices: true, runScripts: false, checkLinks: true };
  const report = makeReport('url', 'https://www.example.com/', settings);
  const issue = (rule, title, selector, html) => ({ rule, category: 'accessibility', severity: 'serious', kind: 'violation', title, why: 'Why it matters.', fix: 'How to fix it.', standards: ['WCAG 2.0 A 1.1.1'], wcagLevel: 'A', source: 'axe-core', nodes: [{ selector, html }] });
  for (let i = 0; i < 12; i++) {
    const issues = [issue('button-name', 'Button has no name', 'header button.menu', '<button class="menu"></button>')];
    // More places for one problem than the plan shows, so the full list is needed.
    if (i === 0) issues.push({ ...issue('image-alt', 'Picture has no text', 'x', 'x'), nodes: Array.from({ length: 30 }, (_, k) => ({ selector: `img.photo-${k}`, html: `<img class="photo-${k}">` })) });
    report.pages.push({ url: `https://www.example.com/page-${i}.html`, title: 'Page ' + i, scannedAt: new Date().toISOString(), status: 200, issues, links: [], stats: { elements: 10, images: 1, links: 1, forms: 0 } });
  }
  finalizeReport(report);

  // ---- the prompt ----
  const prompt = agentPrompt(report, true);
  const short = agentPrompt(report, false);
  want(/attached it to this message, or it is in this project/.test(prompt) && /If you cannot find it, ask me/.test(prompt), 'the prompt works for a file dropped in a chat as well as one in a project');
  want(prompt.includes('ACCESSIBILITY-FIXES-ALL.json') && /If you do not have that file, tell me/.test(prompt), 'with a full list, the prompt names it and says what to do without it');
  want(!short.includes('ACCESSIBILITY-FIXES-ALL.json'), 'without a full list, the prompt does not name one');
  want(/the file wins/.test(prompt), 'the prompt says the plan file owns the rules');
  want(/Do not change the live site/.test(prompt) && /Do not publish/.test(prompt), 'rule 1: work on a copy, do not publish');
  want(/A scan can be wrong/.test(prompt) && /2 or 3 of its places/.test(prompt) && /do not guess/.test(prompt), 'rule 2: check a problem before fixing it, and do not guess');
  want(/needs my yes first/.test(prompt), 'rule 3: visible changes need a yes');
  want(/false alarms you skipped/.test(prompt) && /every alt text you wrote/.test(prompt) && /content you could not reach/.test(prompt), 'the prompt asks for false alarms, alt texts and unreachable content in the final list');
  want(prompt.split(/\s+/).length < 300, 'the prompt is short', prompt.split(/\s+/).length + ' words');

  // ---- the plan file ----
  const md = toMarkdown(report, { fullList: true });
  const rules = md.slice(md.indexOf('## Instructions for the coding agent'), md.indexOf('## WCAG levels'));
  want(/Do not change the live site/.test(rules) && /A scan can be wrong/.test(rules) && /A false alarm needs that proof/.test(rules), 'the plan has the copy rule and the check-first rule, and asks for proof of a false alarm');
  want(/\*\*Content:\*\*/.test(rules) && /\*\*Shared code:\*\*/.test(rules), 'the plan says where to fix: shared code or content');
  want(/add `aria-hidden` just to silence a check/.test(rules), 'the plan forbids hiding things to silence a check');
  want(/browser's own focus ring/.test(rules) && /a focus ring you design yourself/.test(rules), "the browser's own focus ring is pass 1, a designed one is pass 2");
  want(/Keep a list of every alt text you write/.test(rules), 'the plan asks for a list of alt texts');
  want(/Pass 1/.test(rules) && /Pass 2/.test(rules), 'the two passes are still there');
  const numbers = [...rules.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  want(numbers.length >= 10 && numbers.every((n, i) => n === i + 1), 'the rules are numbered 1, 2, 3 ... with no gap', numbers);
  want(!/lowers the error count/.test(md + prompt), 'nothing tells the agent to chase a lower count');
  want(/never make a change only to make a number go down/.test(rules), 'the plan says not to chase the number');

  // ---- the full list ----
  const all = JSON.parse(toFullList(report, {}));
  const places = all.problems.flatMap((p) => p.places);
  const menu = places.find((p) => p.selector === 'header button.menu');
  const photo = places.find((p) => p.selector === 'img.photo-0');
  want(menu?.likelySource === 'shared code' && menu.pageCount === 12, 'a place on 12 pages is marked as shared code', menu);
  want(photo?.likelySource === 'this page', 'a place on one page is marked as this page', photo);
  want(places.length === 31 && places.every((p) => typeof p.likelySource === 'string'), 'every place in the full list says where the fix most likely is', places.length);
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
} finally {
  try { rmSync(out, { recursive: true, force: true }); } catch { /* a temp folder */ }
  await done();
}
