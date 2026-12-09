// End-to-end check of the screens with a real browser.
// Browser mode: needs dist on 8801 and the sample site with CORS on 8802 (node test/serve.mjs).
// Desktop mode: pass --cdp http://127.0.0.1:9333 to drive the running desktop app
// (start it with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333).
import { chromium } from 'playwright';
const args = process.argv.slice(2);
const cdp = args.includes('--cdp') ? args[args.indexOf('--cdp') + 1] : null;
const shots = args.find((a) => a.startsWith('--shots='))?.slice(8) || 'test/shots';
const site = args.find((a) => a.startsWith('--site='))?.slice(7) || 'http://127.0.0.1:8802/index.html';

let browser, page;
if (cdp) {
  browser = await chromium.connectOverCDP(cdp);
  page = browser.contexts()[0].pages()[0];
} else {
  browser = await chromium.launch();
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await page.goto('http://127.0.0.1:8801/');
}
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

await page.evaluate(() => { location.hash = '#/'; });
await page.waitForSelector('.home-hero');
await page.screenshot({ path: shots + '/1-home.png' });

// Whole-site check from the address bar
await page.fill('#address', site);
await page.click('.toolbar button:has-text("Start check")');
await page.waitForSelector('.scanbar', { timeout: 20000 });
await page.waitForTimeout(1500);
await page.screenshot({ path: shots + '/2-scanning.png' });
await page.click('.scanbar button:has-text("More details")');
await page.waitForSelector('.scanbar-drawer');
await page.screenshot({ path: shots + '/2b-scanning-details.png' });
await page.click('.scanbar button:has-text("Pause")');
await page.waitForSelector('.scanbar.paused');
await page.click('.scanbar button:has-text("Resume")');
await page.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 600000 });
await page.waitForSelector('.problem');
const summary = await page.evaluate(() => ({
  title: document.querySelector('.report-head h1')?.textContent,
  score: document.querySelector('.ring .val')?.textContent,
  tabs: [...document.querySelectorAll('.tabs .tab')].map((t) => t.textContent),
  problems: [...document.querySelectorAll('.problem-head')].slice(0, 12).map((t) => t.textContent),
}));
console.log('SITE SCAN', JSON.stringify(summary, null, 1));
await page.screenshot({ path: shots + '/3-report.png' });
await page.click('.problem-head');
await page.screenshot({ path: shots + '/4-problem-open.png' });

for (const r of ['reports', 'options', 'schedule', 'guide']) {
  await page.evaluate((h) => { location.hash = '#/' + h; }, r);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${shots}/5-${r}.png` });
}
console.log('ERRORS', JSON.stringify(errors, null, 1));
if (!cdp) await browser.close();
else await browser.close().catch(() => {});
