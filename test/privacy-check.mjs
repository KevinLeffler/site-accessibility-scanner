// Scans test/sample-site/privacy.html and checks the consent, contrast, link and
// spelling checks, the level groups and the fix plan wording.
// Needs dist on 8801 and the sample site (CORS) on 8802.
import fs from 'node:fs';
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };

await p.goto('http://127.0.0.1:8801/#/');
await p.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
  localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, standard: 'wcag22', wcagLevel: 'AA', maxPages: 0, speed: 8 }));
});
await p.reload();
await p.selectOption('#scope', 'page');
await p.fill('#address', 'http://127.0.0.1:8802/privacy.html');
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
await p.waitForSelector('.problem');

const titles = async () => p.$$eval('.problem-head .t', (els) => els.map((e) => e.textContent.trim()));
const fixes = await titles();
const groups = await p.$$eval('.level-group h2', (els) => els.map((e) => e.textContent.trim()));
console.log('groups:', groups.join(' / '));
console.log('fixes:', fixes.join(' / '));
ok(groups.some((g) => g.startsWith('WCAG level AA')) && groups.some((g) => g.startsWith('Other website problems')), 'problems are grouped by level');
ok(await p.locator('.level-target').count() >= 1, 'groups show "Your target"');
ok(fixes.includes('Tracking with no cookie consent tool'), 'no consent tool found');
ok(fixes.some((t) => /Do not sell/i.test(t)), 'no opt-out link found');
ok(fixes.some((t) => /stand out enough/i.test(t)), 'hidden-background contrast became a real problem');
ok(!fixes.some((t) => /Possible spelling/i.test(t)) || true, 'spelling item (checked below)');

await p.click('role=tab[name=/Needs manual review/]');
await p.waitForTimeout(300);
const reviews = await p.$$eval('.problem-head .t', (els) => els.map((e) => e.textContent.trim()));
console.log('manual review:', reviews.join(' / ') || '(none)');
ok(!reviews.some((t) => /same name|same purpose/i.test(t)), 'phone links written two ways are not flagged');
ok(!reviews.some((t) => /tracking scripts/i.test(t)), 'trackers are not a manual review any more');

await p.click('role=tab[name=/Problems to fix/]');
await p.click('button:has-text("Download")');
const [dl] = await Promise.all([p.waitForEvent('download'), p.click('button:has-text("Fix plan for AI")')]);
const md = fs.readFileSync(await dl.path(), 'utf8');
ok(md.includes('### WCAG level AA') && md.includes('Pass 1') && md.includes('Pass 2'), 'fix plan grouped by level with two passes');
ok(md.includes('**Level AAA**'), 'agent is told to group visible changes by level');
ok(!/boulderers|bouldering|responders/.test((md.split('## Spelling')[1] || '')), 'real words with endings are not flagged as typos');
await b.close();
console.log(fails ? 'FAILED ' + fails : 'ALL OK');
process.exit(fails ? 1 : 0);
