// The "time to go" on the scan screen (src/scan/eta.ts):
// - pages and links are worked out apart and added: pages left x recent time per page, plus
//   links left x the gap between requests (a shop with 6,700 pages and 19,000 links is no
//   longer "everything left x one average for pages and links mixed");
// - no time is shown until a few pages give a time per page; links alone need none;
// - the time per page is the recent average between pages (paused time does not count);
// - the shown time counts down steadily and does not jump when one estimate is far off.
// Needs no server and no build: it bundles the source file it checks.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { here, want, done } from './lib.mjs';

const out = mkdtempSync(join(tmpdir(), 'sitescan-eta-'));
const bundle = await rolldown({ input: { eta: resolve(here, '..', 'src', 'scan', 'eta.ts') }, logLevel: 'silent' });
await bundle.write({ dir: out, format: 'esm' });
const { timeLeft, PageClock, SteadyEta } = await import(pathToFileURL(join(out, 'eta.js')).href);

try {
  const H = 3600_000;
  // A big shop: 6,000 pages left at 2 s each, 19,000 links at one request a second.
  const big = timeLeft({ pagesLeft: 6000, msPerPage: 2000, linksLeft: 19000, gapMs: 1000 });
  want(big === 6000 * 2000 + 19000 * 1000, 'pages x time per page plus links x gap between requests', big / H);
  // The old way: everything left x one average over pages and links mixed. 700 pages and
  // 1,000 links done in 30 minutes gave 1.06 s per thing, far off for either kind.
  const mixed = (6000 + 19000) * ((30 * 60_000) / 1700);
  want(Math.abs(big - mixed) > H, 'the sum differs from the mixed average', { sum: big / H, mixed: mixed / H });
  want(timeLeft({ pagesLeft: 5, msPerPage: null, linksLeft: 10, gapMs: 500 }) === null, 'no time until the time per page is known');
  want(timeLeft({ pagesLeft: 0, msPerPage: null, linksLeft: 10, gapMs: 500 }) === 5000, 'with only links left, links x gap is enough');
  want(timeLeft({ pagesLeft: -3, msPerPage: 2000, linksLeft: -1, gapMs: 500 }) === 0, 'never below zero');

  const clock = new PageClock();
  want(clock.msPerPage === null, 'no time per page before any page');
  for (const t of [0, 2000, 4000, 6000]) clock.done(t);
  want(clock.msPerPage === 2000, 'time per page is the average between finished pages', clock.msPerPage);
  for (let i = 1; i <= 40; i++) clock.done(6000 + i * 1000);
  want(clock.msPerPage === 1000, 'only recent pages count', clock.msPerPage);

  const eta = new SteadyEta();
  const first = eta.next(2 * H, 0);
  want(first === 2 * H, 'the first estimate is shown as it is');
  const later = eta.next(2 * H - 10_000, 10_000);
  want(Math.abs(later - (2 * H - 10_000)) < 1, 'it counts down with the scan time', later);
  const jump = eta.next(4 * H, 11_000);
  want(jump < 2.1 * H, 'one estimate twice as high one second later moves it only a little', jump / H);
  let shown = jump;
  for (let t = 12_000; t <= 300_000; t += 1000) shown = eta.next(4 * H - (t - 11_000), t);
  want(Math.abs(shown - (4 * H - (300_000 - 11_000))) < 60_000, 'it follows an estimate that stays, within a few minutes', shown / H);
  want(eta.next(null, 301_000) === null, 'no estimate, no time shown');
} finally {
  await done();
}
