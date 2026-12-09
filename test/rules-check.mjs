// Scans the sample site with WCAG 2.2 and then the WCAG 3 draft, and lists the
// focus / WCAG 3 / speed problems found. Needs dist on 8801 and the sample site (CORS) on 8802.
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
for (const standard of ['wcag22', 'wcag3']) {
  await p.goto('http://127.0.0.1:8801/#/');
  await p.evaluate((st) => {
    const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
    localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, standard: st, maxPages: 0, speed: 8 }));
  }, standard);
  await p.reload();
  await p.fill('#address', 'http://127.0.0.1:8802/about.html');
  await p.click('.toolbar button:has-text("Start check")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await p.waitForSelector('.problem');
  const rows = await p.$$eval('.problem-head', (els) => els.map((e) => e.querySelector('.t').textContent + ' [' + [...e.querySelectorAll('.tag')].map((t) => t.textContent).join(', ') + ']'));
  console.log('\n' + standard + ':', await p.textContent('.report-head .muted'));
  console.log(rows.filter((r) => /focus|tightly|justified|capital|headings|Scripts block|Many images|HTML is very|structured|robots|llms|sitemap|price|JavaScript runs|AI tools/i.test(r)).join('\n'));
  await p.click('role=tab[name=/Needs a human check/]');
  console.log('needs a check:', (await p.$$eval('.problem-head .t', (els) => els.map((e) => e.textContent))).join(' / '));
  if (standard === 'wcag3') await p.screenshot({ path: 'test/shots/9-wcag3-report.png' });
}
await p.goto('http://127.0.0.1:8801/#/options');
await p.waitForTimeout(400);
await p.screenshot({ path: 'test/shots/8-options.png', fullPage: false });
await b.close();
