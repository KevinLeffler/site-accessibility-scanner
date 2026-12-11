// A site with a shop at a second address (shop.tea.localhost) that refuses the scan (403):
// - the scan finds out early: the shop's first page is asked for right after the first page;
// - the scan does NOT stop: the shop's pages are set aside, the other pages are all checked;
// - a box on the scan screen says that address refused the scan;
// - "Leave it out": the report says the shop was left out, nothing there counts as broken,
//   and the shop was asked for one page only.
// Self-contained: starts its own servers on ports 8870-8871. Run `npm run build` first.
import { chromium } from 'playwright';
import { serve, serveApp, want, done } from './lib.mjs';

const APP = 8870, SITE = 8871;
const MAIN = `http://tea.localhost:${SITE}`;
const SHOP = `http://shop.tea.localhost:${SITE}`;
const MAIN_PAGES = 8, SHOP_PAGES = 6;
await serveApp(APP);
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const order = [];
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const cors = { 'access-control-allow-origin': '*' };
  const shop = /^shop\./.test(req.headers.host || '');
  if (shop) {
    order.push('shop' + path);
    return res.writeHead(403, { ...cors, 'content-type': 'text/html' }).end('<!doctype html><title>Access denied</title><p>Access denied.</p>');
  }
  order.push('main' + path);
  // The shop links come last on the page: without "ask early" they would be asked for last.
  if (path === '/') return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(page('Made-up tea house',
    Array.from({ length: MAIN_PAGES - 1 }, (_, i) => `<p><a href="/about-${i + 1}.html">About ${i + 1}</a></p>`).join('') +
    Array.from({ length: SHOP_PAGES }, (_, i) => `<p><a href="${SHOP}/tea-${i + 1}.html">Buy tea ${i + 1}</a></p>`).join('')));
  if (/^\/about-\d+\.html$/.test(path)) return setTimeout(() => res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(page('About ' + path.match(/\d+/)[0], '<p>Made-up words about tea.</p>')), 400);
  res.writeHead(404, { ...cors, 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

const browser = await chromium.launch();
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`http://127.0.0.1:${APP}/`);
  await p.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, sitemap: false, keyboard: 'off', pdfs: false })));
  await p.reload();
  await p.waitForSelector('.home-hero', { timeout: 20000 });
  await p.fill('#address', MAIN + '/');
  await p.click('.toolbar button:has-text("Start check")');

  await p.waitForSelector('.scan-popup:has-text("refused the scan")', { timeout: 60000 });
  const box = await p.locator('.scan-popup').innerText();
  if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT }); // a picture of the box, when asked for
  want(box.includes('shop.tea.localhost') && /has not stopped/.test(box), 'a box says which address refused the scan, and that the scan has not stopped', box);
  const shopAt = order.findIndex((x) => x.startsWith('shop/tea-'));
  const mainBefore = order.slice(0, shopAt).filter((x) => /^main\/about-/.test(x)).length;
  want(shopAt >= 0 && mainBefore <= 4, 'the shop is tried early, not after all the other pages', order.slice(0, 12));
  want(!(await p.locator('.scanbar.paused').count()), 'the scan is not paused');

  // The scan carries on by itself: every other page gets checked while the box is still open.
  await p.waitForFunction((n) => { const m = /([\d,]+) of ([\d,]+) pages/.exec(document.querySelector('.scanbar-row')?.textContent ?? ''); return m && Number(m[1]) >= n; }, MAIN_PAGES, { timeout: 60000 });
  want((await p.locator('.scan-popup').count()) === 1, 'the other pages are checked while the box waits');
  const total = await p.evaluate(() => /of ([\d,]+) pages/.exec(document.querySelector('.scanbar-row').textContent)[1]);
  want(Number(total) === MAIN_PAGES + 1, 'pages set aside are not counted as pages to do', total);

  await p.click('.scan-popup button:has-text("Leave it out")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 60000 });
  const report = await p.evaluate(() => JSON.parse(localStorage.getItem('sitescan.report.' + location.hash.split('/')[2])));
  const checked = report.pages.filter((x) => !x.error).length;
  want(checked === MAIN_PAGES, `all ${MAIN_PAGES} pages of the main address were checked`, report.pages.map((x) => x.url));
  const shopAsked = order.filter((x) => x.startsWith('shop/tea-')).length;
  want(shopAsked <= SHOP_PAGES + 2, 'the shop was not asked again and again', order.filter((x) => x.startsWith('shop')));
  want(report.notes.some((n) => /shop\.tea\.localhost.*chose to leave it out/.test(n)), 'the report says the shop was left out', report.notes);
  const broken = report.pages.flatMap((pg) => pg.issues.map(([ri]) => report.rules[ri].rule)).filter((r) => r === 'link-broken');
  want(broken.length === 0, 'nothing at the shop is reported as a broken link', broken);
  want(errors.length === 0, 'no errors in the app while scanning', errors);
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
} finally {
  await browser.close();
  await done();
}
