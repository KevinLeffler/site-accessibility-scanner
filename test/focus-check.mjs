// Scans test/sample-site/focus.html inside the app (the scan frame never has real
// focus there) and checks the focus test: the button that hides its focus is
// reported; links with the browser's own ring or their own ring are not.
// Needs dist on 8801 and the sample site (CORS) on 8802.
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto('http://127.0.0.1:8801/#/');
await p.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
  localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, standard: 'wcag22', wcagLevel: 'AA', maxPages: 1, speed: 8 }));
});
await p.reload();
await p.fill('#address', 'http://127.0.0.1:8802/focus.html');
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
await p.waitForSelector('.problem');
const text = (await p.$$eval('.problem', (els) => els.map((e) => e.textContent).join('\n')));
let bad = 0;
const want = (ok, what) => { console.log((ok ? 'OK   ' : 'FAIL ') + what); if (!ok) bad++; };
for (const head of await p.$$('.problem-head')) await head.click();
await p.waitForTimeout(300);
const all = await p.$$eval('.problem', (els) => els.map((e) => e.innerText).join('\n'));
want(/Keyboard focus is invisible/.test(text), 'focus problem reported');
want(/a\.cta/.test(all), 'button that hides its focus is listed');
want(!/a\.plain/.test(all), 'link with the browser ring is not listed');
want(!/a\.ring/.test(all), 'link with its own ring is not listed');
want(/adds "128"/.test(all), 'numbers added by the style sheet are found');
console.log(bad ? `${bad} FAILED` : 'ALL OK');
await b.close();
process.exit(bad ? 1 : 0);
