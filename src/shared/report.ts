import type { Category, Issue, IssueNode, PageResult, Report, ScanSettings, Severity } from './types';
import { CATEGORY_INFO, SEVERITY_INFO } from './types';
import { RULES } from '../engine/rules';
import { wcag3For } from '../engine/wcag3';

export const TOOL_NAME = 'Site Accessibility Scanner 0.2';

export function newId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function makeReport(mode: Report['source']['mode'], target: string, settings: ScanSettings): Report {
  return {
    format: 'site-scan-report',
    version: 1,
    id: newId(),
    tool: TOOL_NAME,
    createdAt: new Date().toISOString(),
    source: { mode, target },
    settings,
    pages: [],
    linkStatus: {},
    notes: [],
  };
}

/** Builds an issue from one of Site Accessibility Scanner's own rules. */
export function ruleIssue(rule: string, nodes: IssueNode[], extra?: Partial<Issue>): Issue {
  const meta = RULES[rule];
  if (!meta) throw new Error('Unknown rule ' + rule);
  return {
    rule,
    category: meta.category,
    severity: meta.severity,
    kind: meta.kind ?? 'violation',
    title: meta.title,
    why: meta.why,
    fix: meta.fix,
    standards: [...(meta.standards ?? []), ...[wcag3For(rule)].filter((x): x is string => !!x)],
    wcagLevel: meta.wcagLevel,
    commonlyCited: meta.commonlyCited,
    source: 'sitescan',
    nodes,
    ...extra,
  };
}

function normalizeUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.href;
  } catch {
    return u;
  }
}

/**
 * Adds results that need more than one page: broken links (from
 * report.linkStatus) and duplicate titles / descriptions. Safe to call twice.
 */
export function finalizeReport(report: Report): Report {
  const status = report.linkStatus ?? {};
  const cats = new Set(report.settings.categories);
  // A search box matters on bigger sites only: small ones are easy to browse from the menu.
  const bigSite = report.pages.filter((p) => !p.error).length >= 30;
  for (const page of report.pages) {
    page.issues = page.issues.filter(
      (i) => !['link-broken', 'resource-broken', 'link-unreachable', 'seo-duplicate-title', 'seo-duplicate-description'].includes(i.rule) && (bigSite || i.rule !== 'use-no-search'),
    );
    if (cats.has('links')) {
      const broken: IssueNode[] = [];
      const brokenRes: IssueNode[] = [];
      const unreachable: IssueNode[] = [];
      for (const link of page.links) {
        const st = status[normalizeUrl(link.href)];
        if (!st) continue;
        // Another website that answers "bad request", "not allowed" or "go away" to a program
        // (social media share and profile links) usually works in a browser: not confirmed, not broken.
        const code = Number(/^answered (\d+) \(blocks link checkers\)/.exec(st.note ?? '')?.[1] ?? st.status);
        if (link.type === 'a' && WONT_TELL.has(code) && otherSite(link.href, report.source.target)) {
          unreachable.push({ selector: link.selector, html: link.html, note: `${link.href} -> HTTP ${code} (the other site would not tell a program whether the page is there)` });
          continue;
        }
        const node: IssueNode = { selector: link.selector, html: link.html, note: `${link.href} -> ${st.status ? 'HTTP ' + st.status : 'no answer'}${st.note ? ' (' + st.note + ')' : ''}` };
        if (st.status >= 400) (link.type === 'a' || link.type === 'iframe' ? broken : brokenRes).push(node);
        else if (st.status === 0 && link.type === 'a') unreachable.push(node);
        else if (st.status === 0) brokenRes.push(node);
      }
      if (broken.length) page.issues.push(ruleIssue('link-broken', broken));
      if (brokenRes.length) page.issues.push(ruleIssue('resource-broken', brokenRes));
      if (unreachable.length) page.issues.push(ruleIssue('link-unreachable', unreachable));
    }
  }
  if (cats.has('search') && report.pages.length > 1) {
    const byTitle = new Map<string, PageResult[]>();
    const byDesc = new Map<string, PageResult[]>();
    for (const p of report.pages) {
      if (p.error) continue;
      const t = p.title.trim();
      if (t) byTitle.set(t, [...(byTitle.get(t) ?? []), p]);
      const d = p.meta?.description?.trim();
      if (d) byDesc.set(d, [...(byDesc.get(d) ?? []), p]);
    }
    for (const [t, pages] of byTitle) {
      if (pages.length < 2) continue;
      for (const p of pages)
        p.issues.push(
          ruleIssue('seo-duplicate-title', [
            { selector: 'title', html: `<title>${escapeHtml(t)}</title>`, note: `Also used on: ${pages.filter((o) => o !== p).map((o) => o.url).slice(0, 5).join(', ')}` },
          ]),
        );
    }
    for (const [d, pages] of byDesc) {
      if (pages.length < 2) continue;
      for (const p of pages)
        p.issues.push(
          ruleIssue('seo-duplicate-description', [
            { selector: 'meta[name="description"]', html: `<meta name="description" content="${escapeHtml(d.slice(0, 120))}">`, note: `Also used on: ${pages.filter((o) => o !== p).map((o) => o.url).slice(0, 5).join(', ')}` },
          ]),
        );
    }
  }
  return report;
}

/** A page whose HTML took longer than this to download is reported as slow. */
export const SLOW_PAGE_MS = 5000;

/** Keeps how long the page's HTML took to download, and reports it when that is slow. */
export function noteDownloadTime(page: PageResult, ms: number | undefined, categories: Category[], twice = false): void {
  if (!ms || ms <= 0 || page.error) return;
  page.stats.downloadMs = Math.round(ms);
  if (ms > SLOW_PAGE_MS && categories.includes('usability'))
    page.issues.push(ruleIssue('perf-slow-page', [{ selector: 'html', html: '<html>', note: `The HTML took ${(ms / 1000).toFixed(1)} seconds to download${twice ? ' (asked for twice; this is the faster time)' : ''}` }]));
}

/**
 * Answers another website gives a program it will not serve, while the same link works in a
 * browser: 400, 401, 403, 405, 429 and 999 (a code some social networks use). 404 and 410 say
 * the page is gone, so those links stay broken.
 */
const WONT_TELL = new Set([400, 401, 403, 405, 429, 999]);

/** The link goes to another website: not the scanned site, and not a sub-site of it (or the site it is a sub-site of). */
export function otherSite(href: string, target: string): boolean {
  try {
    const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
    const a = bare(new URL(href).hostname);
    const b = bare(new URL(target).hostname);
    return !(a === b || a.endsWith('.' + b) || b.endsWith('.' + a));
  } catch {
    return false;
  }
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

// ---------- Grouping for the report screen and the fix plan ----------

/** One distinct element with a problem, and every page it appears on. */
export interface ProblemElement {
  node: IssueNode;
  pages: string[];
}

export interface Problem {
  key: string;
  rule: string;
  category: Category;
  severity: Severity;
  kind: 'violation' | 'review';
  title: string;
  why: string;
  fix: string;
  standards: string[];
  wcagLevel?: 'A' | 'AA' | 'AAA';
  commonlyCited?: boolean;
  helpUrl?: string;
  source: Issue['source'];
  pages: { url: string; nodes: IssueNode[] }[];
  /** Distinct elements, most widespread first. The same header on 5,000 pages is one element. */
  elements: ProblemElement[];
  count: number;
}

/** The WCAG level the owner aims for (Scan options). AA unless they picked A or AAA. */
export function targetLevel(s: { wcagLevel?: string }): 'A' | 'AA' | 'AAA' {
  return s.wcagLevel === 'A' || s.wcagLevel === 'AAA' ? s.wcagLevel : 'AA';
}

export const LEVEL_RANK = { A: 1, AA: 2, AAA: 3 } as const;

export type LevelGroup = 'A' | 'AA' | 'AAA' | 'bp' | 'web';

/** Which level section a problem is listed under in the report and the fix plan. */
export function levelGroup(p: { wcagLevel?: 'A' | 'AA' | 'AAA'; category: Category }): LevelGroup {
  return p.wcagLevel ?? (p.category === 'accessibility' ? 'bp' : 'web');
}

export const LEVEL_GROUPS: { id: LevelGroup; title: string; blurb: string }[] = [
  { id: 'A', title: 'WCAG level A', blurb: 'The minimum. Without these, some people cannot use the site at all.' },
  { id: 'AA', title: 'WCAG level AA', blurb: 'The usual legal target. ADA demand letters and settlements point to this level.' },
  { id: 'AAA', title: 'WCAG level AAA', blurb: 'Extra. Not legally expected for a whole site, but many fixes are free and help real visitors.' },
  { id: 'bp', title: 'Accessibility best practices', blurb: 'Good habits that are not part of WCAG.' },
  { id: 'web', title: 'Other website problems', blurb: 'Links, search engines, speed, code, privacy and more. Not part of WCAG.' },
];

/** Splits a priority-sorted list into the level sections, keeping the order inside each. */
export function byLevel<T extends { wcagLevel?: 'A' | 'AA' | 'AAA'; category: Category }>(list: T[]) {
  return LEVEL_GROUPS.map((g) => ({ ...g, items: list.filter((p) => levelGroup(p) === g.id) })).filter((g) => g.items.length);
}

export function nodeKey(n: IssueNode): string {
  return n.selector + '\u0001' + n.html + '\u0001' + (n.note ?? '');
}

export function groupProblems(report: Report): Problem[] {
  const map = new Map<string, Problem>();
  const pageIdx = new Map<string, Map<string, { url: string; nodes: IssueNode[] }>>();
  const elIdx = new Map<string, Map<string, ProblemElement>>();
  for (const page of report.pages) {
    for (const issue of page.issues) {
      const key = issue.rule + '|' + issue.kind;
      let p = map.get(key);
      if (!p) {
        p = {
          key,
          rule: issue.rule,
          category: issue.category,
          severity: issue.severity,
          kind: issue.kind,
          title: issue.title,
          why: issue.why,
          fix: issue.fix,
          standards: issue.standards,
          wcagLevel: issue.wcagLevel,
          commonlyCited: issue.commonlyCited,
          helpUrl: issue.helpUrl,
          source: issue.source,
          pages: [],
          elements: [],
          count: 0,
        };
        map.set(key, p);
        pageIdx.set(key, new Map());
        elIdx.set(key, new Map());
      }
      if (SEVERITY_INFO[issue.severity].rank < SEVERITY_INFO[p.severity].rank) p.severity = issue.severity;
      const pm = pageIdx.get(key)!;
      const existing = pm.get(page.url);
      if (existing) existing.nodes.push(...issue.nodes);
      else {
        const entry = { url: page.url, nodes: [...issue.nodes] };
        pm.set(page.url, entry);
        p.pages.push(entry);
      }
      const em = elIdx.get(key)!;
      for (const n of issue.nodes) {
        const k = nodeKey(n);
        const el = em.get(k);
        if (el) {
          if (el.pages[el.pages.length - 1] !== page.url) el.pages.push(page.url);
        } else {
          const ne = { node: n, pages: [page.url] };
          em.set(k, ne);
          p.elements.push(ne);
        }
      }
      p.count += Math.max(1, issue.nodes.length);
    }
  }
  for (const p of map.values()) p.elements.sort((a, b) => b.pages.length - a.pages.length);
  return [...map.values()].sort(
    (a, b) =>
      (a.kind === b.kind ? 0 : a.kind === 'violation' ? -1 : 1) ||
      SEVERITY_INFO[a.severity].rank - SEVERITY_INFO[b.severity].rank ||
      Number(!!b.commonlyCited) - Number(!!a.commonlyCited) ||
      b.pages.length - a.pages.length ||
      b.count - a.count,
  );
}

export interface CategoryScore {
  category: Category;
  label: string;
  score: number;
  grade: string;
  counts: Record<Severity, number>;
  problems: number;
  review: number;
  enabled: boolean;
}

export function gradeFor(score: number): string {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 65) return 'C';
  if (score >= 50) return 'D';
  return 'F';
}

/** A simple, explainable score: start at 100, take points off per problem type. */
export function scoreCategories(report: Report, problems: Problem[]): CategoryScore[] {
  const pageCount = Math.max(1, report.pages.filter((p) => !p.error).length);
  return (Object.keys(CATEGORY_INFO) as Category[]).map((category) => {
    const counts: Record<Severity, number> = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    let penalty = 0;
    let review = 0;
    let n = 0;
    for (const p of problems) {
      if (p.category !== category) continue;
      if (p.kind === 'review') {
        review++;
        continue;
      }
      n++;
      counts[p.severity] += p.count;
      const spread = p.pages.length / pageCount; // share of pages affected
      // AAA counts half: it is beyond what the law expects, so it should not sink the score.
      const levelWeight = p.wcagLevel === 'AAA' ? 0.5 : 1;
      penalty += levelWeight * SEVERITY_INFO[p.severity].weight * (0.6 + 0.4 * spread) * (1 + Math.log10(Math.max(1, p.count)));
    }
    const score = Math.max(0, Math.round(100 - penalty));
    return {
      category,
      label: CATEGORY_INFO[category].label,
      score,
      grade: gradeFor(score),
      counts,
      problems: n,
      review,
      enabled: report.settings.categories.includes(category),
    };
  });
}

/** Pages that were really checked. With none, there is nothing to score: never show a clean result. */
export function pagesChecked(report: Report): number {
  return report.pages.filter((p) => !p.error).length;
}

/** Why no page could be checked, in plain words. */
export function noPagesReason(report: Report): string {
  return report.pages.find((p) => p.error)?.error ?? 'No page could be checked at this address.';
}

/** The score kept in the list of saved reports when no page could be checked. */
export const NO_SCORE = -1;

export function overallScore(scores: CategoryScore[]): number {
  const on = scores.filter((s) => s.enabled);
  if (!on.length) return 100;
  // Accessibility counts double: it is the legal risk.
  let total = 0;
  let w = 0;
  for (const s of on) {
    const weight = s.category === 'accessibility' ? 3 : 1;
    total += s.score * weight;
    w += weight;
  }
  return Math.round(total / w);
}

export function siteName(report: Report): string {
  try {
    return new URL(report.source.target).host || report.source.target;
  } catch {
    return report.source.target;
  }
}
