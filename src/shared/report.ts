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
  for (const page of report.pages) {
    page.issues = page.issues.filter(
      (i) => !['link-broken', 'resource-broken', 'link-unreachable', 'seo-duplicate-title', 'seo-duplicate-description'].includes(i.rule),
    );
    if (cats.has('links')) {
      const broken: IssueNode[] = [];
      const brokenRes: IssueNode[] = [];
      const unreachable: IssueNode[] = [];
      for (const link of page.links) {
        const st = status[normalizeUrl(link.href)];
        if (!st) continue;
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

/** A problem only above the owner's target level (e.g. AAA when aiming for AA) is optional, so it counts as Low. */
export function effectiveSeverity(i: { severity: Severity; wcagLevel?: 'A' | 'AA' | 'AAA' }, s: { wcagLevel?: string }): Severity {
  return i.wcagLevel && LEVEL_RANK[i.wcagLevel] > LEVEL_RANK[targetLevel(s)] ? 'minor' : i.severity;
}

export function nodeKey(n: IssueNode): string {
  return n.selector + '\u0001' + n.html + '\u0001' + (n.note ?? '');
}

export function groupProblems(report: Report): Problem[] {
  const map = new Map<string, Problem>();
  const pageIdx = new Map<string, Map<string, { url: string; nodes: IssueNode[] }>>();
  const elIdx = new Map<string, Map<string, ProblemElement>>();
  for (const page of report.pages) {
    for (const raw of page.issues) {
      const issue = { ...raw, severity: effectiveSeverity(raw, report.settings) };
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
      penalty += SEVERITY_INFO[p.severity].weight * (0.6 + 0.4 * spread) * (1 + Math.log10(Math.max(1, p.count)));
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
