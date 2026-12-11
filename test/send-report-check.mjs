// Sending a report to someone:
// - "Save file" on a line of Saved reports writes the report as one .json file;
// - another person (here: the same app with its saved reports wiped) opens that file with
//   "Open a report file", sees the same report, and it is added to their saved reports;
// - a file that is not a report is refused with a plain message.
// Self-contained: starts its own servers on ports 8866-8867. Run `npm run build` first.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, serveApp, want, done } from './lib.mjs';

const APP = 8866, SITE = 8867;
await serveApp(APP);
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const cors = { 'access-control-allow-origin': '*' };
  if (path === '/') return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(page('Made-up tea shop', '<p><a href="/green.html">Green tea</a></p><img src="/cup.png">'));
  if (path === '/green.html') return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(page('Green tea', '<p>A made-up tea.</p><img src="/leaf.png">'));
  res.writeHead(404, { ...cors, 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

const browser = await chromium.launch();
const dir = mkdtempSync(join(tmpdir(), 'sitescan-send-'));
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`http://127.0.0.1:${APP}/`);
  await p.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, sitemap: false, keyboard: 'off', pdfs: false })));
  await p.reload();
  await p.waitForSelector('.home-hero', { timeout: 20000 });
  await p.fill('#address', `http://127.0.0.1:${SITE}/`);
  await p.click('.toolbar button:has-text("Start check")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 90000 });
  const id = await p.evaluate(() => location.hash.split('/')[2]);
  const problemsBefore = await p.evaluate((i) => JSON.parse(localStorage.getItem('sitescan.report.' + i)), id);

  // The sender: Saved reports -> Save file.
  await p.goto(`http://127.0.0.1:${APP}/#/reports`);
  await p.waitForSelector('.report-item');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.report-item button:has-text("Save file")')]);
  const file = join(dir, dl.suggestedFilename());
  await dl.saveAs(file);
  want(/^site-scan-.*\.json$/.test(dl.suggestedFilename()), 'Save file writes one .json file named after the site', dl.suggestedFilename());
  const sent = JSON.parse(readFileSync(file, 'utf8'));
  want(JSON.stringify(sent) === JSON.stringify(problemsBefore), 'the file holds the whole report', Object.keys(sent));

  // The receiver: an app with no reports at all.
  await p.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('sitescan.report.') || k === 'sitescan.index') localStorage.removeItem(k); });
  await p.reload();
  await p.goto(`http://127.0.0.1:${APP}/#/reports`);
  await p.waitForSelector('button:has-text("Open a report file")');
  want((await p.locator('.report-item').count()) === 0, 'the receiver starts with no reports');
  await p.click('button:has-text("Open a report file")');
  await p.setInputFiles('input[type=file]', file);
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 20000 });
  want((await p.evaluate(() => location.hash.split('/')[2])) === id, 'the file opens as the same report');
  await p.waitForSelector('h1');
  want(/127\.0\.0\.1/.test(await p.locator('body').innerText()), 'the opened report shows the site');
  await p.goto(`http://127.0.0.1:${APP}/#/reports`);
  await p.waitForSelector('.report-item');
  want((await p.locator('.report-item').count()) === 1, 'the opened report is added to the receiver\'s saved reports');

  // A file that is not a report.
  const bad = join(dir, 'not-a-report.json');
  writeFileSync(bad, JSON.stringify({ hello: 'there', pages: '<img src=x onerror=alert(1)>' }));
  await p.click('button:has-text("Open a report file")');
  await p.setInputFiles('input[type=file]', bad);
  await p.waitForSelector('[role=alert]:has-text("not a Site Accessibility Scanner report")', { timeout: 10000 });
  want((await p.locator('.report-item').count()) === 1, 'a file that is not a report is refused and nothing is added');
  want(errors.length === 0, 'no errors in the app', errors);
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
} finally {
  await browser.close();
  await done();
}
