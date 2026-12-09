// Checks the "Most pages to scan" choice: Whole site (no limit) or a number.
// Needs dist on 8801 and the sample site with CORS on 8802 (node test/serve.mjs).
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto('http://127.0.0.1:8801/#/options');
await p.click('text=Set a limit');
await p.fill('#max', '2');
console.log('number box shown with a limit:', await p.isVisible('#max'));
await p.evaluate(() => { location.hash = '#/'; });
await p.waitForSelector('.home-hero');
console.log('start page says:', await p.textContent('.home-hero .faint'));
await p.fill('#address', 'http://127.0.0.1:8802/index.html');
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
await p.waitForSelector('.report-head');
console.log('with limit 2:', await p.textContent('.report-head .muted'));
await p.evaluate(() => { location.hash = '#/options'; });
await p.click('text=Whole site (no limit)');
console.log('number box after Whole site:', await p.isVisible('#max'));
await p.screenshot({ path: 'test/shots/8-options.png' });
await p.evaluate(() => { location.hash = '#/'; });
await p.waitForSelector('.home-hero');
console.log('start page says:', await p.textContent('.home-hero .faint'));
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
await p.waitForSelector('.report-head');
console.log('whole site:', await p.textContent('.report-head .muted'));
await b.close();
