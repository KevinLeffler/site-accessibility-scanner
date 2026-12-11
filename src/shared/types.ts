// Shared report format. The web app, the in-page engine, the bookmarklet and
// the command-line scanner all read and write this shape, so keep it stable.

export type Category =
  | 'accessibility'
  | 'links'
  | 'search'
  | 'standards'
  | 'compatibility'
  | 'usability'
  | 'privacy'
  | 'ai';

export type Severity = 'critical' | 'serious' | 'moderate' | 'minor';

export interface IssueNode {
  /** CSS selector that finds the element on the page. */
  selector: string;
  /** Short HTML snippet of the element. */
  html: string;
  /** Extra detail for this one element (e.g. the measured contrast). */
  note?: string;
  /** For spelling findings: the word that was flagged. */
  word?: string;
}

export interface Issue {
  /** Rule id, e.g. "image-alt" (axe-core) or "seo-meta-description-missing" (Site Accessibility Scanner). */
  rule: string;
  category: Category;
  severity: Severity;
  /** "violation" = definitely wrong. "review" = a person must look. */
  kind: 'violation' | 'review';
  title: string;
  why: string;
  fix: string;
  /** e.g. ["WCAG 2.0 A 1.1.1", "Section 508"] */
  standards: string[];
  /** WCAG level the rule maps to, if any. */
  wcagLevel?: 'A' | 'AA' | 'AAA';
  /** Often named in ADA demand letters and lawsuits. */
  commonlyCited?: boolean;
  helpUrl?: string;
  source: 'axe-core' | 'sitescan';
  nodes: IssueNode[];
}

export interface LinkInfo {
  href: string;
  text: string;
  selector: string;
  html: string;
  /** a = link, img/script/css/iframe/media = loaded resource */
  type: 'a' | 'img' | 'script' | 'css' | 'iframe' | 'media' | 'other';
  /** A picture that was seen loading on the page: its address works, no link check needed. */
  loaded?: boolean;
}

export interface PageResult {
  url: string;
  title: string;
  scannedAt: string;
  status?: number;
  error?: string;
  issues: Issue[];
  links: LinkInfo[];
  /** Words of the visible text, for the spelling check. Removed before the report is kept. */
  words?: { w: string; sel: string; ctx: string }[];
  /** Page facts used for checks across pages. */
  meta?: { description?: string; canonical?: string };
  /** The page is almost empty until its scripts run. Removed before the report is kept. */
  needsScripts?: boolean;
  stats: {
    elements: number;
    images: number;
    links: number;
    forms: number;
    bytes?: number;
    /** How long the page's HTML took to download (not counting waits under the speed limit). */
    downloadMs?: number;
    durationMs?: number;
    /** Tab stops found, when the keyboard test ran on this page. */
    tabStops?: number;
    /** The page was checked with its own scripts running. */
    scripts?: boolean;
    /** The other screen sizes the page was checked at, each with the problems only that size showed. */
    sizes?: { laptop?: number; tablet?: number; phone?: number };
  };
  /** The page layout group (pages built from the same template share it). */
  layout?: string;
}

export interface Report {
  format: 'site-scan-report';
  version: 1;
  id: string;
  tool: string;
  createdAt: string;
  source: {
    mode: 'url' | 'paste' | 'files' | 'bookmarklet' | 'cli';
    target: string;
  };
  settings: ScanSettings;
  pages: PageResult[];
  /** Links checked for broken targets: url -> status (0 = could not connect). */
  linkStatus?: Record<string, { status: number; note?: string }>;
  notes?: string[];
}

export interface ScanSettings {
  /** Most pages to check. 0 = no limit (the whole site). */
  maxPages: number;
  wcagLevel: 'A' | 'AA' | 'AAA';
  /** Which rulebook: WCAG 2.2 (what the law points to today) or the WCAG 3 working draft. */
  standard?: 'wcag22' | 'wcag3';
  /** Speed limit: requests per second to the same website. */
  speed?: number;
  categories: Category[];
  bestPractices: boolean;
  runScripts: boolean;
  /**
   * With runScripts on: run them on every page. Off (default): on a few pages of each layout.
   * A page's scripts ask the site for much more than the page itself, and the speed limit
   * does not cover those requests.
   */
  scriptsEvery?: boolean;
  checkLinks: boolean;
  /** Keyboard test: every page (default), a few pages of each layout, or off. */
  keyboard?: 'layouts' | 'all' | 'off';
  /** Also check sub-sites of the site (shop.example.com when the site is example.com). On unless false. */
  subdomains?: boolean;
  /** Read the site's sitemap files to find pages nothing links to. On unless false. */
  sitemap?: boolean;
  /** Also check each page on a phone-size screen (320px wide, the same as 400% zoom). On unless false. */
  phone?: boolean;
  /**
   * With phone on: the full checks at the small laptop, tablet and phone widths on every page.
   * Off (default): on a few pages of each layout (every page still gets the phone's sideways-scroll check).
   */
  sizesEvery?: boolean;
  /** Download linked PDF files and check them. On unless false. */
  pdfs?: boolean;
  /** Use the sign-in saved for the site, to check the pages behind its login (desktop app only). */
  signIn?: boolean;
}

export const DEFAULT_SETTINGS: ScanSettings = {
  maxPages: 0,
  wcagLevel: 'AA',
  standard: 'wcag22',
  speed: 1,
  categories: ['accessibility', 'links', 'search', 'standards', 'compatibility', 'usability', 'privacy', 'ai'],
  bestPractices: true,
  runScripts: false,
  checkLinks: true,
  keyboard: 'all',
  subdomains: true,
  sitemap: true,
  phone: true,
  pdfs: true,
};

/** The page limit as a number; "no limit" becomes a number too big to reach. */
export function pageLimit(s: { maxPages: number }): number {
  return s.maxPages > 0 ? s.maxPages : Number.MAX_SAFE_INTEGER;
}

/** "every page" or "up to 500 pages". */
export function pageLimitText(s: { maxPages: number }): string {
  return s.maxPages > 0 ? `up to ${s.maxPages.toLocaleString()} pages` : 'every page (no limit)';
}

export function standardText(s: { standard?: string; wcagLevel: string }): string {
  return s.standard === 'wcag3' ? `WCAG 3 draft (plus all WCAG 2.2 checks), target level ${s.wcagLevel || 'AA'}` : `WCAG 2.2 level ${s.wcagLevel}`;
}

export function speedText(speed?: number): string {
  const v = speed ?? 1;
  return v < 1 ? 'very gentle speed' : v === 1 ? 'gentle speed' : v <= 3 ? 'normal speed' : 'fast speed';
}

export const CATEGORY_INFO: Record<Category, { label: string; blurb: string }> = {
  accessibility: { label: 'Accessibility', blurb: 'WCAG 2.2 and ADA problems that block disabled visitors' },
  links: { label: 'Broken links', blurb: 'Links and files that go nowhere' },
  search: { label: 'Search engines', blurb: 'Titles, descriptions and tags search engines read' },
  standards: { label: 'Code standards', blurb: 'Old, invalid or messy HTML' },
  compatibility: { label: 'Browsers & phones', blurb: 'Things that break on some browsers or devices' },
  usability: { label: 'Usability', blurb: 'Things that make the site harder to use' },
  privacy: { label: 'Privacy & security', blurb: 'Trackers, insecure forms and pages' },
  ai: { label: 'AI search & agents', blurb: 'Whether ChatGPT, Google AI answers and shopping agents can read and understand your site' },
};

export const SEVERITY_INFO: Record<Severity, { label: string; rank: number; weight: number }> = {
  critical: { label: 'Critical', rank: 0, weight: 14 },
  serious: { label: 'High', rank: 1, weight: 7 },
  moderate: { label: 'Medium', rank: 2, weight: 3 },
  minor: { label: 'Low', rank: 3, weight: 1 },
};
