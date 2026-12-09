// Scans test/sample-site/checks.html (one page) and prints every problem with its notes.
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
await p.fill('#address', 'http://127.0.0.1:8802/checks.html');
await p.click('.toolbar button:has-text("Start check")');
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
await p.waitForSelector('.problem');
for (const tab of ['Must fix', 'Needs a human check']) {
  const t = await p.$(`role=tab[name=/${tab}/]`);
  if (t) await t.click();
  await p.waitForTimeout(300);
  for (const head of await p.$$('.problem-head')) {
    const title = await head.$eval('.t', (e) => e.textContent);
    await head.click();
    await p.waitForTimeout(80);
  }
  const rows = await p.$$eval('.problem', (els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 600)));
  console.log('\n==== ' + tab + ' (' + rows.length + ')');
  for (const r of rows) console.log('- ' + r);
}
await b.close();
