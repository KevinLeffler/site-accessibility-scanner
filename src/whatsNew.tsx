// "What's new": a box shown once after the app updated itself, with what changed.
// Release notes on GitHub are read by almost nobody before they press "Update now",
// so anything a person must know (above all: "your score may change") goes here too.
//
// EVERY RELEASE: add an entry at the top of WHATS_NEW for the new version, in plain words.
// Put what changes a person's results first, with important: true.

import { useEffect, useRef, useState } from 'react';
import { appVersion } from './desktop';
import { listReports } from './scan/store';
import { useScan } from './scan/controller';
import { Icon } from './ui/common';

interface Entry {
  version: string;
  items: { title: string; text: string; important?: boolean }[];
}

/** Newest first. */
export const WHATS_NEW: Entry[] = [
  {
    version: '0.6.5',
    items: [
      {
        title: 'New: a California privacy rule that starts January 1, 2027',
        text: 'Some businesses that sell only online must give people a web form, not just an email address, to ask to see, correct or delete their personal data. If your privacy page speaks about California rights and the scan finds only an email address, it is now listed under Needs manual review. Many small businesses are too small for this law to cover them.',
      },
    ],
  },
  {
    version: '0.6.4',
    items: [
      {
        title: 'Your numbers will drop: fewer false alarms',
        text: 'The scan was checked against real pages, and ten kinds of finding turned out to be wrong much of the time. They are fixed. The biggest: "Keyboard focus goes to something you cannot see" no longer counts closed filter groups, size and colour buttons, or rows that scroll. Your site did not change: the scan did. Compare new reports with other new reports.',
        important: true,
      },
      { title: 'Contrast', text: 'Text that is only there for screen readers is no longer judged. Text over a colour fade is now measured. What the scan cannot tell is listed as Medium, for a person to check, not as a High failure.' },
      { title: 'Checked too early', text: 'A wide table that your site makes scrollable just after the page loads is no longer reported. A page that was slow once is asked for a second time before it is called slow.' },
      { title: 'Smaller fixes', text: 'No more typos from words that a tag or a soft hyphen cuts in two. A hidden radio button is not "a choice with only one option". A sign-in hand-over step is not counted as a page. color-mix() with a plain colour line before it is fine.' },
    ],
  },
  {
    version: '0.6.3',
    items: [
      {
        title: 'An address without "www" works again',
        text: 'If you typed your-site.com and the site moves visitors to www.your-site.com, the scan could end at once with "No pages could be checked" and HTTP 403. The first page was asked for in the wrong way, and the site\'s bot guard refused it. The scan now follows the move.',
        important: true,
      },
    ],
  },
  {
    version: '0.6.2',
    items: [
      {
        title: 'No more "Resume" for ever',
        text: 'When a site refused 5 pages in a row, Resume asked for the same 5 pages again, so the scan could never get past them. Now Resume asks once more, then moves on. A new button, Carry on without them, stops the questions.',
        important: true,
      },
      { title: 'A shop at its own address no longer stops the scan', text: 'Some sites have a part at another address (shop.your-site.com), often run by another company with its own bot check. The scan now tries it at the start. If it refuses, a box tells you, its pages are set aside, and the scan carries on. Pass the check in the box and those pages are scanned too.' },
      { title: 'A real PDF report', text: 'Download, then PDF report, now makes a clean document: the score, a bar for each area, what to fix first, and every problem with why it matters and how to fix it. No more buttons and menus on paper.' },
      { title: 'Send a report to someone', text: 'On Saved reports, press Save file on a report and send that file. The other person opens it with Open a report file, in their own copy of this app.' },
    ],
  },
  {
    version: '0.6.1',
    items: [
      {
        title: 'Your numbers will change',
        text: 'The scan has new checks on the HTML code of each page, so it can find more problems. It also drops four kinds of false alarm, so some old findings go away. Your site did not change: the scan did. Compare new reports with other new reports.',
        important: true,
      },
      { title: 'Faster link checks', text: 'The page view now loads every picture, so pictures no longer wait in line at the end of the scan. On a big shop this takes a lot off the links part.' },
      { title: 'A better time left', text: 'The time left counts pages and links apart, and counts down steadily. It no longer says many hours too much on a big site.' },
      { title: 'A safer fix prompt', text: 'The prompt for your AI coding agent is short now. It tells the agent to work on a copy, to check each problem on the real page before it changes anything, and to ask before a change people can see.' },
      { title: 'Links that say no are not broken', text: 'A link to another site that refuses the scan is listed as "could not be confirmed" for a person to check. Only a page that is really gone counts as broken.' },
      { title: 'Other screen sizes on every page', text: 'A new setting runs the laptop, tablet and phone checks on every page, not only a few pages of each layout.' },
    ],
  },
  {
    version: '0.6.0',
    items: [
      {
        title: 'Your score may drop',
        text: 'The scan now checks four screen sizes instead of two: a monitor, a laptop, a tablet and a phone. It finds problems the old scan could not see. Your site did not get worse: the scan got more thorough. Compare new reports with other new reports.',
        important: true,
      },
      { title: 'Monitor and phone side by side', text: 'While a scan runs you see each page as a full 1920 by 1080 monitor and as a phone, next to each other. Cards under them count the pages and problems for each screen size.' },
      { title: 'Sites that ask "are you a person?"', text: 'The scan never answers that itself. It stops and asks you. Press Open the check, pass it in the window that opens, then press Done.' },
      { title: 'Refused is not broken', text: 'A page the site refuses (often bot protection) is listed as refused, never as a broken link.' },
    ],
  },
];

const SEEN_KEY = 'sitescan.seenVersion';
/** A title ends with a full stop, unless it already ends with a mark of its own. */
const stop = (t: string) => (/[.?!]["']?$/.test(t) ? t : t + '.');
/** At most this many versions are shown in full (someone who skipped many updates). */
const MAX_VERSIONS = 3;

/** -1, 0 or 1, comparing "0.6.0" style version numbers. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * What to show now: the entries newer than the version last seen, up to this app's version.
 * A new install (nothing seen, no reports) shows nothing. Someone who used the app before
 * this box existed (nothing seen, but reports) gets the latest entries.
 */
export function entriesToShow(seen: string | null, hasReports: boolean, current = appVersion, all = WHATS_NEW): Entry[] {
  if (!seen && !hasReports) return [];
  const due = all.filter((e) => compareVersions(e.version, current) <= 0 && (!seen || compareVersions(e.version, seen) > 0));
  // Older than the newest few: only what a person must know (a score that may change) is kept.
  const older = due.slice(MAX_VERSIONS)
    .map((e) => ({ ...e, items: e.items.filter((i) => i.important) }))
    .filter((e) => e.items.length > 0);
  return [...due.slice(0, MAX_VERSIONS), ...older];
}

export function WhatsNew() {
  const scan = useScan();
  const [show, setShow] = useState<Entry[] | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Never over a scheduled scan (nobody is there), and only once the app knows if it is one.
    if (!scan.launchChecked || scan.scheduled || show) return;
    const seen = localStorage.getItem(SEEN_KEY);
    if (seen === appVersion) return;
    void listReports()
      .then((r) => r.length > 0, () => false)
      .then((hasReports) => {
        const list = entriesToShow(seen, hasReports);
        if (list.length) setShow(list);
        else localStorage.setItem(SEEN_KEY, appVersion);
      });
  }, [scan.launchChecked, scan.scheduled]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    localStorage.setItem(SEEN_KEY, appVersion);
    setShow([]);
  };

  useEffect(() => {
    if (!show?.length) return;
    const opener = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('h2')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab' && box.current) {
        const f = [...box.current.querySelectorAll<HTMLElement>('button, a[href]')];
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [show]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!show?.length) return null;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal whats-new" role="dialog" aria-modal="true" aria-labelledby="wn-h" ref={box}>
        <div className="modal-head">
          <div className="grow">
            <h2 id="wn-h" tabIndex={-1} style={{ outline: 'none' }}><Icon name="sparkle" /> What's new in version {appVersion}</h2>
            <p className="muted" style={{ margin: 0 }}>The app updated itself. Here is what changed.</p>
          </div>
          <button className="btn btn-ghost btn-sm" type="button" onClick={close} aria-label="Close"><Icon name="x" /></button>
        </div>
        {show.map((e) => (
          <section key={e.version} className="whats-new-version" aria-label={'Version ' + e.version}>
            {show.length > 1 && <h3>Version {e.version}</h3>}
            {e.items.filter((i) => i.important).map((i) => (
              <div key={i.title} className="callout warn"><p><b>{stop(i.title)}</b> {i.text}</p></div>
            ))}
            {e.items.some((i) => !i.important) && (
              <ul>
                {e.items.filter((i) => !i.important).map((i) => (
                  <li key={i.title}><b>{stop(i.title)}</b> {i.text}</li>
                ))}
              </ul>
            )}
          </section>
        ))}
        <div className="whats-new-foot">
          <button className="btn btn-primary" type="button" onClick={close}>Got it</button>
        </div>
      </div>
    </div>
  );
}
