// Hand-off to an AI coding agent: the files written after a scan, and the answers to an
// agent's tool calls (MCP). The Rust side (agent.rs) speaks the protocol and starts the
// owner's command; what a report says is worked out here, with the same code as the screens.
import type { IssueNode, PageResult, Report, ScanSettings } from '../shared/types';
import { SEVERITY_INFO } from '../shared/types';
import { groupProblems, NO_SCORE, overallScore, pagesChecked, scoreCategories, siteName, type Problem } from '../shared/report';
import { FIX_PLAN_FILE, FULL_LIST_FILE, planCut, toFullList, toMarkdown } from '../shared/markdown';
import { compareReports, notifyContent } from '../shared/notify';
import { forgetReportList, listReports, loadReport, loadSettings, reportFileText, type ReportSummary } from './store';
import { normalizeUrl } from './crawler';

/** Fixed names, so an agent always knows where to look. */
export const AGENT_REPORT_FILE = 'accessibility-report.json';
export const AGENT_SUMMARY_FILE = 'accessibility-summary.txt';

export interface AgentRule {
  site: string;
  folder: string;
  command: string;
  manual: boolean;
}
export interface AgentSettings {
  rules: AgentRule[];
}
export interface HandOff {
  folder: string;
  started: boolean;
  log: string;
  note: string;
}

/** "https://WWW.Example.com/shop" -> "example.com". The same rule as site_key in agent.rs. */
export function siteKey(s: string): string {
  let t = s.trim().toLowerCase();
  t = t.split('://').pop() ?? '';
  t = t.split(/[/?#]/)[0];
  t = t.split('@').pop() ?? '';
  return t.replace(/^www\./, '').replace(/[^a-z0-9.\-:]/g, '').slice(0, 120);
}

/** One page, whatever the spelling of its address: no "www.", no slash at the end, http = https. */
export function pageKey(url: string): string {
  try {
    const u = new URL(normalizeUrl(/^https?:\/\//i.test(url) ? url : 'https://' + url));
    return siteKey(u.host) + (u.pathname.replace(/\/+$/, '') || '/') + u.search;
  } catch {
    return url.trim().toLowerCase();
  }
}

/** The same page at another address (a staging copy): only the path and the query count. */
function pathKey(url: string): string {
  const k = pageKey(url);
  const i = k.indexOf('/');
  return i < 0 ? '/' : k.slice(i);
}

/** The files a folder gets after a scan. */
export async function handOffFiles(report: Report): Promise<{ name: string; content: string }[]> {
  const site = siteName(report);
  const prev = (await listReports()).find((s) => s.site === site && s.id !== report.id && s.createdAt < report.createdAt);
  const before = prev ? await loadReport(prev.id) : null;
  const full = planCut(report) > 0;
  return [
    { name: FIX_PLAN_FILE, content: toMarkdown(report, { fullList: full }) },
    ...(full ? [{ name: FULL_LIST_FILE, content: toFullList(report) }] : []),
    { name: AGENT_REPORT_FILE, content: reportFileText(report) },
    { name: AGENT_SUMMARY_FILE, content: notifyContent(report, compareReports(report, before)).text },
  ];
}

export function reportScore(report: Report): number {
  return pagesChecked(report) ? overallScore(scoreCategories(report, groupProblems(report))) : NO_SCORE;
}

// ---------------- tool answers ----------------

export interface ToolCall {
  id: number;
  name: string;
  args: Record<string, unknown>;
}
export interface ToolAnswer {
  text: string;
  isError?: boolean;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const fail = (text: string): ToolAnswer => ({ text, isError: true });
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + ' ...' : s);
const day = (iso: string) => iso.slice(0, 16).replace('T', ' ');

/** Reports of website scans (not pasted HTML or uploaded files), newest first. */
async function siteReports(site: string): Promise<ReportSummary[]> {
  forgetReportList();
  const all = (await listReports()).filter((r) => r.mode === 'url').sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const key = siteKey(site);
  return key ? all.filter((r) => siteKey(r.site) === key) : all;
}

function findPage(report: Report, url: string): PageResult | undefined {
  const k = pageKey(url);
  return report.pages.find((p) => pageKey(p.url) === k);
}

/**
 * The report a call is about: the one named, or the newest of the site. When a page is
 * given, the newest report that has that page (a later one-page scan does not hide it).
 */
async function pickReport(args: Record<string, unknown>, page = ''): Promise<{ report: Report } | { error: string }> {
  const id = str(args.report_id);
  if (id) {
    const r = await loadReport(id);
    return r ? { report: r } : { error: `There is no saved report with the id "${id}". Call list_reports.` };
  }
  const site = str(args.site) || page;
  const list = await siteReports(site);
  if (!list.length) {
    return { error: site ? `There is no saved report for ${siteKey(site)}. Call list_reports to see the sites, or scan the site in the app first.` : 'There are no saved reports yet. Scan a website in the app first.' };
  }
  const sites = [...new Set(list.map((r) => siteKey(r.site)))];
  if (!site && sites.length > 1) return { error: `There are reports for more than one site. Say which with "site": ${sites.join(', ')}` };
  let first: Report | null = null;
  for (const s of list.slice(0, 8)) {
    const r = await loadReport(s.id);
    if (!r) continue;
    first ??= r;
    if (!page || findPage(r, page)) return { report: r };
    // A full scan that does not have the page is the answer too: the page is not part of the site's report.
    if (r.pages.length > 1) break;
  }
  return first ? { report: first } : { error: 'The report could not be opened.' };
}

/** Checks that need more than one page, or the site's own address: a one-page check cannot judge them. */
const SITE_WIDE = /^(seo-duplicate-|use-no-search$|ai-robots-|ai-no-llms|ai-no-sitemap)/;

/** The problems of one page, as the report screens group them. */
export function pageProblems(report: Report, page: PageResult): Problem[] {
  return groupProblems({ ...report, pages: [page] });
}

const MAX_ELEMENTS = 10;

function describeNode(n: IssueNode): string {
  const lines = ['- `' + n.selector + '`'];
  if (n.html) lines.push('  ' + cut(n.html.replace(/\s+/g, ' '), 300));
  if (n.note) lines.push('  Note: ' + cut(n.note, 300));
  return lines.join('\n');
}

function describeProblem(p: Problem, n: number, detail = true): string {
  const nodes = p.pages.flatMap((x) => x.nodes);
  const head = `### ${n}. [${SEVERITY_INFO[p.severity].label}] ${p.title}`;
  const facts = [`Rule: ${p.rule}`, p.standards.length ? p.standards.join(', ') : '', p.kind === 'review' ? 'A person must check this: a tool cannot confirm it.' : ''].filter(Boolean).join(' | ');
  if (!detail) return `${head}\n${facts}\nElements: ${nodes.length}`;
  return [
    head,
    facts,
    `Why: ${p.why}`,
    `Fix: ${p.fix}`,
    `Elements (${nodes.length}):`,
    ...nodes.slice(0, MAX_ELEMENTS).map(describeNode),
    ...(nodes.length > MAX_ELEMENTS ? [`- ... and ${nodes.length - MAX_ELEMENTS} more`] : []),
  ].join('\n');
}

const bySeverity = (a: Problem, b: Problem) => SEVERITY_INFO[a.severity].rank - SEVERITY_INFO[b.severity].rank;
const countOf = (p: Problem) => p.pages.reduce((n, x) => n + x.nodes.length, 0);

function listReportsText(list: ReportSummary[]): string {
  if (!list.length) return 'There are no saved reports of a website scan. Scan a website in the app first.';
  return list.slice(0, 40).map((r) => `- ${r.site} | ${day(r.createdAt)} | ${r.score === NO_SCORE ? 'no score (no page could be checked)' : 'score ' + r.score + '/100'} | ${r.pages} page${r.pages === 1 ? '' : 's'} | ${r.problems} problem types | id ${r.id}`).join('\n');
}

function pagesText(report: Report, limit: number): string {
  const rows = report.pages
    .map((p) => {
      const fixes = p.issues.filter((i) => i.kind === 'violation');
      return { url: p.url, error: p.error, types: fixes.length, elements: fixes.reduce((n, i) => n + i.nodes.length, 0) };
    })
    .sort((a, b) => b.elements - a.elements);
  return [
    `Report of ${siteName(report)}, ${day(report.createdAt)} (id ${report.id}): ${report.pages.length} pages. Worst first.`,
    ...rows.slice(0, limit).map((r) => `- ${r.url} | ${r.error ? 'not checked: ' + r.error : `${r.types} problem types, ${r.elements} elements`}`),
    ...(rows.length > limit ? [`... and ${rows.length - limit} more pages. Ask with a larger "limit".`] : []),
  ].join('\n');
}

function pageProblemsText(report: Report, page: PageResult): string {
  if (page.error) return `${page.url} was not checked in the report of ${day(report.createdAt)}: ${page.error}`;
  const all = pageProblems(report, page).sort(bySeverity);
  const fixes = all.filter((p) => p.kind === 'violation');
  const reviews = all.filter((p) => p.kind === 'review');
  return [
    `${page.url} in the report of ${day(report.createdAt)} (id ${report.id}): ${fixes.length} problem types to fix, ${reviews.length} for a person to check.`,
    '',
    '## To fix',
    ...(fixes.length ? fixes.map((p, i) => describeProblem(p, i + 1)) : ['Nothing found.']),
    '',
    '## A person must check',
    ...(reviews.length ? reviews.map((p, i) => describeProblem(p, i + 1)) : ['Nothing.']),
  ].join('\n');
}

/** What a new check of one page shows, set against the page in a saved report. */
export function compareText(now: Report, url: string, before: { report: Report; page: PageResult } | null): string {
  const page = now.pages[0];
  if (!page || page.error) {
    return `${url} could not be checked: ${page?.error ?? 'the page did not open'}. Nothing was compared. If this is a copy on this computer, check that it is running.`;
  }
  const nowAll = pageProblems(now, page).sort(bySeverity);
  const local = (p: Problem) => !SITE_WIDE.test(p.rule);
  const nowFixes = nowAll.filter((p) => p.kind === 'violation' && local(p));
  const reviews = nowAll.filter((p) => p.kind === 'review' && local(p));
  const out: string[] = [`Checked now: ${page.url}`, `Page title: ${page.title || '(none)'}`];
  // The address led somewhere else (a sign-in page, an error page): that page is not the one that was fixed.
  const moved = pathKey(page.url) !== pathKey(url);
  if (moved) out.push(`WARNING: you asked for ${url} but the site showed ${page.url}. If that is a sign-in or error page, this result says nothing about your fix.`);
  if (!before || before.page.error) {
    out.push(
      before ? `The saved report could not check this page (${before.page.error}), so there is nothing to compare with.` : 'This page is not in a saved report, so there is nothing to compare with.',
      '',
      `## Problems to fix now (${nowFixes.length})`,
      ...(nowFixes.length ? nowFixes.map((p, i) => describeProblem(p, i + 1)) : ['None found.']),
    );
  } else {
    const was = pageProblems(before.report, before.page).filter((p) => p.kind === 'violation' && local(p)).sort(bySeverity);
    const nowBy = new Map(nowFixes.map((p) => [p.key, p]));
    const wasKeys = new Set(was.map((p) => p.key));
    const gone = was.filter((p) => !nowBy.has(p.key));
    const still = was.filter((p) => nowBy.has(p.key));
    const added = nowFixes.filter((p) => !wasKeys.has(p.key));
    out.push(
      `Compared with: ${before.page.url} in the report of ${day(before.report.createdAt)} (id ${before.report.id})`,
      `Result: ${gone.length} gone, ${still.length} still there, ${added.length} new.${!still.length && !added.length && !moved ? ' The page passes every automatic check that was compared.' : ''}`,
      '',
      `## Gone (${gone.length})`,
      ...(gone.length ? gone.map((p) => `- [${SEVERITY_INFO[p.severity].label}] ${p.title} (${p.rule}): was ${countOf(p)} element${countOf(p) === 1 ? '' : 's'}`) : ['None.']),
      '',
      `## Still there (${still.length})`,
      ...(still.length ? still.map((p, i) => `Before: ${countOf(p)} element${countOf(p) === 1 ? '' : 's'}. Now: ${countOf(nowBy.get(p.key)!)}.\n` + describeProblem(nowBy.get(p.key)!, i + 1)) : ['None.']),
      '',
      `## New (${added.length})`,
      ...(added.length ? ['A check of one page looks harder than a full scan does (it always runs the keyboard test and every screen size), so a "new" problem may have been there before.', ...added.map((p, i) => describeProblem(p, i + 1))] : ['None.']),
    );
  }
  out.push('', `## A person must check (${reviews.length})`, ...(reviews.length ? ['A tool cannot confirm these, before or after a fix.', ...reviews.map((p, i) => describeProblem(p, i + 1, false))] : ['Nothing.']));
  out.push('', 'Not compared: findings that need the whole site (pages that share a title or a description, the site search, robots.txt, llms.txt, the sitemap). A full scan in the app checks those.');
  return out.join('\n');
}

const PLAN_MAX = 120_000;

/**
 * Answers one tool call. `checkPage` runs the real checker on one address and gives the
 * one-page report (it is not saved with the owner's reports).
 */
export async function answerTool(call: ToolCall, checkPage: (url: string, settings: ScanSettings) => Promise<Report>): Promise<ToolAnswer> {
  const a = call.args ?? {};
  try {
    if (call.name === 'list_reports') return { text: listReportsText(await siteReports(str(a.site))) };

    if (call.name === 'get_fix_plan') {
      const got = await pickReport(a);
      if ('error' in got) return fail(got.error);
      const md = toMarkdown(got.report, { fullList: false });
      return { text: md.length > PLAN_MAX ? md.slice(0, PLAN_MAX) + '\n\n[Cut here: the plan is longer. Use list_pages and get_page_problems for the rest.]' : md };
    }

    if (call.name === 'list_pages') {
      const got = await pickReport(a);
      if ('error' in got) return fail(got.error);
      const limit = Math.min(Math.max(Number(a.limit) || 50, 1), 500);
      return { text: pagesText(got.report, limit) };
    }

    if (call.name === 'get_page_problems') {
      const url = str(a.url);
      if (!url) return fail('Give the page address in "url".');
      const got = await pickReport(a, url);
      if ('error' in got) return fail(got.error);
      const page = findPage(got.report, url);
      if (!page) return fail(`${url} is not in the report of ${siteName(got.report)} from ${day(got.report.createdAt)}. Call list_pages to see the pages it has.`);
      return { text: pageProblemsText(got.report, page) };
    }

    if (call.name === 'check_page') {
      let url = str(a.url);
      if (!url) return fail('Give the address to check in "url".');
      if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
      try {
        new URL(url);
      } catch {
        return fail(`"${url}" is not a web address.`);
      }
      const like = str(a.compare_to) || url;
      let got = await pickReport(a, like);
      if ('error' in got && str(a.report_id)) return fail(got.error);
      // A copy at an address of its own (staging, localhost) has no report. When the app
      // knows one site only, the copy stands for that site.
      const copy = 'error' in got && !str(a.compare_to);
      if (copy) got = await pickReport({ site: str(a.site) });
      let before: { report: Report; page: PageResult } | null = null;
      if (!('error' in got)) {
        // The same address, or (for a copy) the same path.
        const page = findPage(got.report, like) ?? (copy ? got.report.pages.find((p) => pathKey(p.url) === pathKey(url)) : undefined);
        if (page) before = { report: got.report, page };
      }
      const settings: ScanSettings = { ...('error' in got ? loadSettings() : got.report.settings), maxPages: 1 };
      const now = await checkPage(url, settings);
      return { text: compareText(now, url, before) };
    }

    return fail(`Unknown tool: ${call.name}`);
  } catch (e) {
    return fail('The app could not do this: ' + String((e as Error)?.message || e));
  }
}
