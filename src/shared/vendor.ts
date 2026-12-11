// Another company's part of a page, and ready-made emails to that company.
//
// Some findings are in something the site owner did not make and cannot fix alone: a
// style file loaded from another website, or a tool (booking form, chat box, map) that
// sits in a frame. They count in the score like any other problem, because visitors
// meet them on the owner's site and the owner answers for them. But they are marked, and
// for each such company the report offers an email the owner can copy and send.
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

/**
 * Paths where a site platform serves its own files on the site's address: Shopify's
 * storefront files (/cdn/shopifycloud/), WordPress itself (/wp-includes/, not the theme)
 * and Cloudflare's (/cdn-cgi/). The site owner cannot edit them.
 */
export const PLATFORM_FILES = /^\/(?:cdn\/shopifycloud|wp-includes|cdn-cgi)\//i;

/** Rules that are only ever about another company's part of the page. */
export const VENDOR_RULES = new Set(['std-css-other-company', 'a11y-frame-not-checked']);

const MAX_MAILS = 25;
const MAX_LINES = 15;
const MAX_PAGES = 8;
const MAX_KINDS = 12;

/** A style-file finding's note is "<file address>, line <n>: <what is wrong>". */
const CSS_NOTE = /^(https?:\/\/\S+?), line (\d+): ([\s\S]*)$/;
/** A frame the scan lists: its note starts "From <host>" (see movingAndEmbedded in the engine). */
const FRAME_NOTE = /^From (\[[^\]]+\]|[^\s(:.]+(?:\.[^\s(:.]+)*)/;
/** A problem found inside such a frame: its note starts with frameMark(host). */
const FRAME_FINDING = /^In the tool from (\S+) \(another company's code\)/;

/** How a problem found inside another company's frame is marked, at the start of its note. */
export function frameMark(host: string): string {
  return `In the tool from ${host} (another company's code)`;
}

/** The other company a finding belongs to, if it was found inside that company's frame. */
export function frameHostOf(note: string | undefined): string | undefined {
  return FRAME_FINDING.exec(note ?? '')?.[1];
}

/** Is this problem, or a part of it, in another company's code? */
export function vendorPart(p: Problem): 'all' | 'some' | 'none' {
  if (VENDOR_RULES.has(p.rule)) return 'all';
  const n = p.elements.filter((e) => frameHostOf(e.node.note)).length;
  return n === 0 ? 'none' : n === p.elements.length ? 'all' : 'some';
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const sign = 'Thank you,\n[your name]\n[your website]';

function cssMails(p: Problem, site: string): VendorMail[] {
  // host -> file -> its mistakes
  const hosts = new Map<string, Map<string, { line: number; what: string; code: string }[]>>();
  for (const el of p.elements) {
    const m = CSS_NOTE.exec(el.node.note ?? '');
    if (!m) continue;
    let host: string;
    try {
      const u = new URL(m[1]);
      // The platform's own files on the site's address: the platform is who to write to.
      host = PLATFORM_FILES.test(u.pathname) ? `the site platform (${u.pathname.split('/').slice(0, 3).join('/')}/ on ${u.host})` : u.host;
    } catch { continue; }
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

/** What the scan found inside one company's frames, over the whole report: one entry per kind of problem. */
function foundInside(report: Report, host: string): { title: string; standard: string; places: number; example: string }[] {
  const kinds = new Map<string, { title: string; standard: string; places: Set<string>; example: string }>();
  for (const pg of report.pages)
    for (const i of pg.issues)
      for (const n of i.nodes) {
        if (frameHostOf(n.note) !== host) continue;
        const k = kinds.get(i.rule) ?? kinds.set(i.rule, { title: i.title, standard: i.standards.find((s) => s.startsWith('WCAG 2')) ?? '', places: new Set(), example: n.html.trim().slice(0, 140) }).get(i.rule)!;
        // One place in the tool is one place, on however many of the site's pages the tool sits.
        k.places.add((n.selector.split(' >> ')[1] ?? n.selector) + '\u0001' + n.html);
      }
  return [...kinds.values()].map((k) => ({ title: k.title, standard: k.standard, places: k.places.size, example: k.example })).sort((a, b) => b.places - a.places);
}

function frameMails(hosts: Map<string, Set<string>>, report: Report, site: string, level: string, listPages: boolean): VendorMail[] {
  return [...hosts.entries()].map(([host, pages]) => {
    const list = [...pages];
    const found = foundInside(report, host);
    const total = found.reduce((n, k) => n + k.places, 0);
    const where = listPages
      ? [`We use your tool (from ${host}) on our website, ${site}. It shows on ${plural(list.length, 'this page', 'these pages')}:`, '', ...list.slice(0, MAX_PAGES).map((u) => '  ' + u), ...(list.length > MAX_PAGES ? [`  ... and ${list.length - MAX_PAGES} more`] : [])]
      : [`We use your tool (from ${host}) on our website, ${site}.`];
    const problems = found.length
      ? [
          '',
          `A check of our site looked inside your tool and found ${total} accessibility ${plural(total, 'problem', 'problems')}:`,
          '',
          ...found.slice(0, MAX_KINDS).flatMap((k) => [`  - ${k.title}${k.standard ? ' (' + k.standard + ')' : ''}: ${k.places} ${plural(k.places, 'place', 'places')}`, ...(k.example ? [`      for example: ${k.example}`] : [])]),
          ...(found.length > MAX_KINDS ? [`  ... and ${found.length - MAX_KINDS} more kinds`] : []),
          '',
          'The check was made with Site Accessibility Scanner, a free tool that uses the open-source axe-core rules. A tool cannot find everything, so there may be more.',
        ]
      : [];
    return {
      host,
      about: found.length ? `${total} ${plural(total, 'problem', 'problems')} found inside its tool` : `a tool on ${list.length} ${plural(list.length, 'page', 'pages')}`,
      subject: found.length ? `Accessibility problems in your tool on ${site}` : `Is your tool on ${site} accessible? (${level})`,
      body: [
        'Hello,',
        '',
        ...where,
        ...problems,
        '',
        'Our visitors use your tool as part of our site. So it has to work for people with disabilities too: with the keyboard only, with a screen reader, at 400% zoom, and with enough colour contrast. We answer for it by law.',
        '',
        'Could you send us:',
        '',
        ...(found.length ? [`  1. When you will fix ${plural(total, 'this problem', 'these problems')}.`, `  2. Your accessibility conformance report for ${level} (often called a VPAT or ACR).`] : [`  1. Your accessibility conformance report for ${level} (often called a VPAT or ACR).`, '  2. The problems you know about, and when you plan to fix them.']),
        '',
        sign,
      ].join('\n'),
    };
  });
}

/** The ready-made emails for one finding of the report: one per other company it involves. */
export function vendorMails(p: Problem, report: Report): VendorMail[] {
  if (vendorPart(p) === 'none') return [];
  // Pasted HTML and uploaded files have no address of their own: the owner fills in the site's name.
  const live = report.source.mode !== 'paste' && report.source.mode !== 'files';
  const site = live ? siteName(report) : '[your website]';
  const level = 'WCAG 2.2 level ' + (report.settings.wcagLevel === 'A' ? 'A' : 'AA');
  let mails: VendorMail[];
  if (p.rule === 'std-css-other-company') mails = cssMails(p, site);
  else {
    // The companies this finding involves, and the pages their tool is on.
    const hosts = new Map<string, Set<string>>();
    for (const el of p.elements) {
      const host = p.rule === 'a11y-frame-not-checked' ? FRAME_NOTE.exec(el.node.note ?? '')?.[1] : frameHostOf(el.node.note);
      if (!host) continue;
      const pages = hosts.get(host) ?? hosts.set(host, new Set()).get(host)!;
      for (const u of el.pages) pages.add(u);
    }
    mails = frameMails(hosts, report, site, level, live);
  }
  return mails.sort((a, b) => a.host.localeCompare(b.host)).slice(0, MAX_MAILS);
}

/** The whole email as one text, ready to paste into a mail program. */
export function mailText(m: VendorMail): string {
  return `Subject: ${m.subject}\n\n${m.body}\n`;
}
