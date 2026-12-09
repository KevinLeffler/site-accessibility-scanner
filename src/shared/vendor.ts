// Ready-made emails to other companies. Some findings are in something the site owner
// did not make and cannot fix: a style file loaded from another website, or a tool
// (booking form, chat box, map) that sits in a frame. For each such company the
// report offers an email the owner can copy, add an address to, and send.
import type { Report } from './types';
import { siteName, type Problem } from './report';

export interface VendorMail {
  /** The other company's website name, e.g. "cdn.example.net". */
  host: string;
  /** One line for the list: what this email is about. */
  about: string;
  subject: string;
  body: string;
}

/** Rules whose findings are about another company's part of the page. */
export const VENDOR_RULES = new Set(['std-css-other-company', 'a11y-frame-not-checked']);

const MAX_MAILS = 25;
const MAX_LINES = 15;
const MAX_PAGES = 8;

/** A style-file finding's note is "<file address>, line <n>: <what is wrong>". */
const CSS_NOTE = /^(https?:\/\/\S+?), line (\d+): ([\s\S]*)$/;
/** A frame finding's note starts "From <host>" (see movingAndEmbedded in the engine). */
const FRAME_NOTE = /^From ([^\s(:]+)/;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const sign = 'Thank you,\n[your name]\n[your website]';

function cssMails(p: Problem, site: string): VendorMail[] {
  // host -> file -> its mistakes
  const hosts = new Map<string, Map<string, { line: number; what: string; code: string }[]>>();
  for (const el of p.elements) {
    const m = CSS_NOTE.exec(el.node.note ?? '');
    if (!m) continue;
    let host: string;
    try { host = new URL(m[1]).host; } catch { continue; }
    const files = hosts.get(host) ?? hosts.set(host, new Map()).get(host)!;
    const list = files.get(m[1]) ?? files.set(m[1], []).get(m[1])!;
    list.push({ line: Number(m[2]), what: m[3].trim(), code: el.node.html.trim() });
  }
  return [...hosts.entries()].map(([host, files]) => {
    const count = [...files.values()].reduce((n, l) => n + l.length, 0);
    const parts: string[] = [];
    for (const [file, list] of files) {
      parts.push(file);
      for (const x of list.sort((a, b) => a.line - b.line).slice(0, MAX_LINES)) parts.push(`  Line ${x.line}: ${x.what}` + (x.code && !x.what.includes(x.code) ? `\n      ${x.code.slice(0, 120)}` : ''));
      if (list.length > MAX_LINES) parts.push(`  ... and ${list.length - MAX_LINES} more`);
      parts.push('');
    }
    return {
      host,
      about: `${count} ${plural(count, 'mistake', 'mistakes')} in ${files.size} style ${plural(files.size, 'file', 'files')}`,
      subject: `Code ${plural(count, 'mistake', 'mistakes')} in your style ${plural(files.size, 'file', 'files')} (used on ${site})`,
      body: [
        'Hello,',
        '',
        `Our website, ${site}, loads ${plural(files.size, 'a style file', 'style files')} from ${host}.`,
        `A check of our site found ${plural(count, 'something in it that browsers skip', 'some things in ' + plural(files.size, 'it', 'them') + ' that browsers skip')}:`,
        '',
        ...parts,
        `${plural(count, 'It may be', 'Some may be')} there on purpose, for older browsers. If not, could you fix ${plural(count, 'it', 'them')} in your next version?`,
        '',
        'The check was made with Site Accessibility Scanner, a free tool. It compares style files with the CSS standard.',
        '',
        sign,
      ].join('\n'),
    };
  });
}

function frameMails(p: Problem, site: string, level: string, listPages: boolean): VendorMail[] {
  const hosts = new Map<string, Set<string>>();
  for (const el of p.elements) {
    const host = FRAME_NOTE.exec(el.node.note ?? '')?.[1];
    if (!host) continue;
    const pages = hosts.get(host) ?? hosts.set(host, new Set()).get(host)!;
    for (const u of el.pages) pages.add(u);
  }
  return [...hosts.entries()].map(([host, pages]) => {
    const list = [...pages];
    return {
      host,
      about: `a tool on ${list.length} ${plural(list.length, 'page', 'pages')}`,
      subject: `Is your tool on ${site} accessible? (${level})`,
      body: [
        'Hello,',
        '',
        ...(listPages
          ? [`We use your tool (from ${host}) on our website, ${site}. It shows on ${plural(list.length, 'this page', 'these pages')}:`, '', ...list.slice(0, MAX_PAGES).map((u) => '  ' + u), ...(list.length > MAX_PAGES ? [`  ... and ${list.length - MAX_PAGES} more`] : [])]
          : [`We use your tool (from ${host}) on our website, ${site}.`]),
        '',
        'Our visitors use it as part of our site. So it has to work for people with disabilities too: with the keyboard only, with a screen reader, at 400% zoom, and with enough colour contrast.',
        '',
        'Could you send us:',
        '',
        `  1. Your accessibility conformance report for ${level} (often called a VPAT or ACR).`,
        '  2. The problems you know about, and when you plan to fix them.',
        '',
        sign,
      ].join('\n'),
    };
  });
}

/** The ready-made emails for one finding of the report: one per other company. */
export function vendorMails(p: Problem, report: Report): VendorMail[] {
  if (!VENDOR_RULES.has(p.rule)) return [];
  // Pasted HTML and uploaded files have no address of their own: the owner fills in the site's name.
  const live = report.source.mode !== 'paste' && report.source.mode !== 'files';
  const site = live ? siteName(report) : '[your website]';
  const level = 'WCAG 2.2 level ' + (report.settings.wcagLevel === 'A' ? 'A' : 'AA');
  const mails = p.rule === 'std-css-other-company' ? cssMails(p, site) : frameMails(p, site, level, live);
  return mails.sort((a, b) => a.host.localeCompare(b.host)).slice(0, MAX_MAILS);
}

/** The whole email as one text, ready to paste into a mail program. */
export function mailText(m: VendorMail): string {
  return `Subject: ${m.subject}\n\n${m.body}\n`;
}
