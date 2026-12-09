// The fix plan box: a small plan can be copied and says it is complete; a plan
// that cannot show every place asks for the fix package (plan + full list).
// Needs dist on 8801 and the sample site (CORS) on 8802.
import fs from 'node:fs';
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };

async function scan(url) {
  await p.goto('http://127.0.0.1:8801/#/');
  await p.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
    localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, standard: 'wcag22', wcagLevel: 'AA', maxPages: 0, speed: 8 }));
  });
  await p.reload();
  await p.selectOption('#scope', 'page');
  await p.fill('#address', url);
  await p.click('.toolbar button:has-text("Start check")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await p.waitForSelector('.problem');
  await p.click('button:has-text("Fix with AI")');
  await p.waitForSelector('[role=dialog]');
}

// Small page: everything fits.
await scan('http://127.0.0.1:8802/privacy.html');
ok(await p.locator('.plan-complete').count() === 1, 'small plan says it is complete');
ok(await p.locator('button:has-text("Or copy the whole plan")').count() === 1, 'small plan can be copied');
ok(await p.locator('button:has-text("Save fix package")').count() === 0, 'small plan has no package button');

// Twelve different photos with no alt: more than the plan shows.
await scan('http://127.0.0.1:8802/many.html');
ok(await p.locator('.plan-big').count() === 1, 'big plan says it is too big to copy');
ok(await p.locator('button:has-text("Or copy the whole plan")').count() === 0, 'big plan has no copy button');
const prompt = await p.textContent('.prompt-box');
ok(prompt.includes('ACCESSIBILITY-FIXES-ALL.json'), 'prompt names the full list file');
const files = {};
p.on('download', async (d) => { files[d.suggestedFilename()] = fs.readFileSync(await d.path(), 'utf8'); });
await p.click('button:has-text("Save fix package")');
for (let i = 0; i < 50 && Object.keys(files).length < 2; i++) await p.waitForTimeout(100);
const md = files['ACCESSIBILITY-FIXES.md'] || '';
const raw = files['ACCESSIBILITY-FIXES-ALL.json'] || '';
ok(md.includes('ACCESSIBILITY-FIXES-ALL.json') && md.includes('More in the full list'), 'plan points to the full list');
let list = null;
try { list = JSON.parse(raw); } catch (e) { console.log(String(e)); }
ok(!!list, 'full list is valid JSON');
const alt = list?.problems.find((x) => /image/i.test(x.title) && x.places.length >= 12);
ok(!!alt, 'full list has all 12 photos under one problem');
if (alt) ok(md.includes(`#### ${alt.n}. `) && md.includes(`under problem ${alt.n} in`), 'problem numbers match between the two files');
ok(raw.split('\n').filter((l) => l.startsWith('{"selector"')).length >= 12, 'one place per line');
await b.close();
console.log(fails ? 'FAILED ' + fails : 'ALL OK');
process.exit(fails ? 1 : 0);
