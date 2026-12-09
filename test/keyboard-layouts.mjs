// Whole sample site with the keyboard test on "a few pages per layout": the fix plan
// must say how many pages and layouts were keyboard-tested, never over 3 per layout.
// With --default the keyboard setting is left unset: every page must be tested.
// Needs dist on 8801 and the sample site (CORS) on 8802.
import { chromium } from 'playwright';
import { promises as fs } from 'node:fs';
const dflt = process.argv.includes('--default');
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto('http://127.0.0.1:8801/#/');
await p.evaluate((dflt) => {
  const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
  const n = { ...s, maxPages: 0, speed: 8, keyboard: 'layouts' };
  if (dflt) delete n.keyboard;
  localStorage.setItem('sitescan.settings', JSON.stringify(n));
}, dflt);
await p.reload();
await p.fill('#address', 'http://127.0.0.1:8802/index.html');
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 300000 });
await p.waitForSelector('.problem');
await p.click('button:has-text("Download")');
const [dl] = await Promise.all([p.waitForEvent('download'), p.click('button:has-text("Fix plan for AI")')]);
const md = await fs.readFile(await dl.path(), 'utf8');
const m = md.match(/Keyboard test: run on (\d+) pages?, covering (\d+) of (\d+) page layouts?/);
console.log(m ? m[0] : 'NO KEYBOARD LINE');
const pages = +(md.match(/Pages scanned: (\d+)/)?.[1] ?? 0);
const ok = m && (dflt ? +m[1] === pages && +m[2] === +m[3] : +m[1] <= 3 * +m[2] && +m[2] <= +m[3]);
console.log('pages scanned', pages);
console.log(ok ? 'ALL OK' : 'FAILED');
await b.close();
process.exit(ok ? 0 : 1);
