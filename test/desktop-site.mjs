// Drives the running desktop app (debug port 9333) through one whole-site scan with
// strict settings (WCAG AAA, page scripts on, gentle speed) and waits for the report.
// Usage: node test/desktop-site.mjs https://example.com/
import { chromium } from 'playwright';
const site = process.argv[2];
const b = await chromium.connectOverCDP('http://127.0.0.1:9333');
const p = b.contexts()[0].pages()[0];
await p.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
  localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, wcagLevel: 'AAA', standard: 'wcag22', maxPages: 0, speed: 1, runScripts: true, checkLinks: true, bestPractices: true }));
  location.hash = '#/';
});
await p.reload();
await p.waitForSelector('.home-hero');
await p.fill('#address', site);
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 1_800_000 });
await p.waitForSelector('.problem');
console.log('DONE', await p.textContent('.report-head .muted'));
await b.close().catch(() => {});
