// Light-weight report files. A big site repeats the same header, footer and
// product-card problems on thousands of pages, so a saved report stores each
// rule's text once and each problem element once, and pages just point at them.
// A 5,000-page scan stays a few megabytes and opens in seconds.

import type { Issue, IssueNode, PageResult, Report } from './types';
import { nodeKey } from './report';

type RuleMeta = Omit<Issue, 'nodes' | 'severity'>;

export interface PackedReport extends Omit<Report, 'pages'> {
  packed: 1;
  rules: RuleMeta[];
  nodes: IssueNode[];
  pages: (Omit<PageResult, 'issues'> & { issues: [rule: number, severity: Issue['severity'], nodes: number[]][] })[];
}

export function packReport(r: Report): PackedReport {
  const rules: RuleMeta[] = [];
  const ruleIdx = new Map<string, number>();
  const nodes: IssueNode[] = [];
  const nodeIdx = new Map<string, number>();
  const pages = r.pages.map((p) => ({
    ...p,
    issues: p.issues.map((i): [number, Issue['severity'], number[]] => {
      const { nodes: ns, severity, ...meta } = i;
      const rk = i.rule + '|' + i.kind + '|' + i.title;
      let ri = ruleIdx.get(rk);
      if (ri === undefined) {
        ri = rules.length;
        rules.push(meta);
        ruleIdx.set(rk, ri);
      }
      return [
        ri,
        severity,
        ns.map((n) => {
          const k = nodeKey(n);
          let ni = nodeIdx.get(k);
          if (ni === undefined) {
            ni = nodes.length;
            nodes.push(n);
            nodeIdx.set(k, ni);
          }
          return ni;
        }),
      ];
    }),
  }));
  return { ...r, packed: 1, rules, nodes, pages };
}

export function isPacked(x: unknown): x is PackedReport {
  return !!x && (x as PackedReport).packed === 1 && Array.isArray((x as PackedReport).rules);
}

export function unpackReport(p: PackedReport): Report {
  const { rules, nodes, packed: _p, ...rest } = p;
  void _p;
  return {
    ...rest,
    pages: p.pages.map((pg) => ({
      ...pg,
      issues: pg.issues.map(([ri, severity, ns]) => ({ ...rules[ri], severity, nodes: ns.map((n) => nodes[n]) }) as Issue),
    })),
  } as Report;
}

/** Shares identical element records in memory while a long scan runs. */
export class NodeInterner {
  private map = new Map<string, IssueNode>();
  intern(page: PageResult) {
    for (const i of page.issues) {
      i.nodes = i.nodes.map((n) => {
        const k = nodeKey(n);
        const hit = this.map.get(k);
        if (hit) return hit;
        this.map.set(k, n);
        return n;
      });
    }
  }
}
