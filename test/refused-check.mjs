// A site that refuses the scan (403) on page after page, as bot protection does:
// - a refused page is never reported as a broken link;
// - after 5 refusals in a row the scan stops asking and says so, and waits;
// - the report says which pages the site refused.
// Self-contained: starts its own servers on ports 8856-8857. Run `npm run build` first.
import { chromium } from 'playwright';
import { serve, serveApp, want, done } from './lib.mjs';

const APP = 8856, SITE = 8857;
const PAGES = 9;
await serveApp(APP);
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
let asked = 0;
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const cors = { 'access-control-allow-origin': '*' };
  if (path === '/') return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(page('Made-up tea shop', Array.from({ length: PAGES - 1 }, (_, i) => `<p><a href="/tea-${i + 1}.html">Tea ${i + 1}</a></p>`).join('')));
  if (/^\/tea-\d+\.html$/.test(path)) {
    asked++;
    return res.writeHead(403, { ...cors, 'content-type': 'text/html' }).end('<!doctype html><title>Access denied</title><p>Access denied.</p>');
  }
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
  await p.fill('#address', `http://127.0.0.1:${SITE}/`);
  await p.click('.toolbar button:has-text("Start check")');
  await p.waitForSelector('.scanbar-note:has-text("refused the last 5 pages")', { timeout: 60000 });
  const askedAtPause = asked;
  await p.waitForTimeout(2500);
  // (Up to 4 pages are asked for ahead of time at this speed, so a few more may have gone out.)
  want(askedAtPause >= 5 && askedAtPause <= 9 && asked === askedAtPause, 'after 5 refused pages in a row the scan stops asking and waits', { askedAtPause, asked });
  // Resume: the scan tries again, then the rest of the pages are refused too, then Stop.
  await p.click('button:has-text("Resume")');
  await p.waitForSelector('.scanbar-note:has-text("refused the last 5 pages")', { timeout: 60000 });
  want(asked > askedAtPause, 'Resume asks for the refused pages again', { asked });
  p.once('dialog', (d) => d.accept());
  await p.click('button:has-text("Stop and see results")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 60000 });
  const report = await p.evaluate(() => JSON.parse(localStorage.getItem('sitescan.report.' + location.hash.split('/')[2])));
  const broken = report.pages.flatMap((pg) => pg.issues.map(([ri]) => report.rules[ri].rule)).filter((r) => r === 'link-broken');
  want(broken.length === 0, 'no refused page is reported as a broken link', broken);
  const st = report.linkStatus[`http://127.0.0.1:${SITE}/tea-1.html`];
  want(st && st.status === 200 && /refused the scan/.test(st.note), 'a refused page is listed as refused', st);
  want(report.notes.some((n) => /The site refused the scan on \d+ pages/.test(n)), 'the report says the site refused pages', report.notes);
  want(errors.length === 0, 'no errors in the app while scanning', errors);
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
} finally {
  await browser.close();
  await done();
}
