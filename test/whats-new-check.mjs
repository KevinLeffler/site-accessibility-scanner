// The "What's new" box after an update:
// - someone who last used an older version sees it once, with the important part first;
// - after "Got it" it does not come back;
// - a new install (nothing seen, no reports) never sees it;
// - someone who used the app before the box existed (no version seen, but reports) sees it.
// Self-contained: starts its own server on port 8859. Run `npm run build` first.
import { chromium } from 'playwright';
import { serveApp, want, done } from './lib.mjs';

const APP = 8859;
await serveApp(APP);
const browser = await chromium.launch();
const open = async (prep) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.log('PAGE ERROR', e.message));
  await p.goto(`http://127.0.0.1:${APP}/`);
  await p.evaluate(prep);
  await p.reload();
  await p.waitForSelector('.home-hero', { timeout: 20000 });
  await p.waitForTimeout(800);
  return p;
};
const box = (p) => p.$('[role="dialog"][aria-labelledby="wn-h"]');

try {
  // Updated from an older version.
  let p = await open(() => { localStorage.clear(); localStorage.setItem('sitescan.seenVersion', '0.5.2'); });
  want(!!(await box(p)), 'someone who last used an older version sees the box');
  const text = (await (await box(p))?.innerText()) ?? '';
  want(/Your score may drop/.test(text), 'it says the score may drop', text.slice(0, 200));
  want(await p.evaluate(() => document.activeElement?.id === 'wn-h'), 'the box gets the keyboard focus');
  await p.click('[role="dialog"] button:has-text("Got it")');
  want(!(await box(p)), '"Got it" closes it');
  await p.reload();
  await p.waitForSelector('.home-hero');
  await p.waitForTimeout(800);
  want(!(await box(p)), 'it does not come back after "Got it"');
  await p.context().close();

  // A new install.
  p = await open(() => localStorage.clear());
  want(!(await box(p)), 'a new install does not see it');
  want((await p.evaluate(() => localStorage.getItem('sitescan.seenVersion'))) !== null, 'a new install remembers the version, so it never sees this one later');
  await p.context().close();

  // Used the app before the box existed: no version seen, but a saved report.
  p = await open(() => { localStorage.clear(); localStorage.setItem('sitescan.index', JSON.stringify([{ id: 'r1', site: 'example.com', target: 'https://example.com/', mode: 'url', createdAt: '2026-01-01T00:00:00Z', pages: 3, score: 80, problems: 5 }])); });
  want(!!(await box(p)), 'someone with reports from before sees it');
  await p.keyboard.press('Escape');
  want(!(await box(p)), 'Escape closes it');
  await p.context().close();
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
} finally {
  await browser.close();
  await done();
}
