// "Other screen sizes: every page". Six made-up pages of one layout, each with a nameless
// button that only a small laptop (1280 wide) shows.
// - by default the full checks at the other sizes run on 3 pages of the layout, so 3 are found;
// - with "Every page" they run on all 6 pages, and each page says it was looked at as a
//   small laptop, a tablet and a phone;
// - the option is on the Scan options screen, next to "Check other screen sizes too".
// Self-contained: starts its own servers on ports 8863-8864. Run `npm run build` first.
import { chromium } from 'playwright';
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8863, SITE = 8864;
await serveApp(APP);
const PAGES = 6;
const page = (n) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up lamp shop, page ${n}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 18px/1.5 sans-serif; color: #111; background: #fff; }
  .only-laptop { display: none; }
  @media (min-width: 1200px) and (max-width: 1350px) { .only-laptop { display: block; } }
  button { min-width: 48px; min-height: 48px; }
</style></head><body><main>
<h1>Made-up lamp shop, page ${n}</h1>
<p>Lamps that do not exist.</p>
<div class="only-laptop"><button type="button" class="laptop-menu"></button></div>
<nav aria-label="Pages">${Array.from({ length: PAGES }, (_, k) => `<a href="/p${k + 1}">Page ${k + 1}</a>`).join(' ')}</nav>
</main></body></html>`;
await serve(SITE, (req, res) => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : page(req.url)));

const base = { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false };
const pagesWith = (report) => new Set(findings(report, 'button-name').filter((l) => l.includes('small laptop screen (1280px wide)')).map((l) => l.split(' | ')[0])).size;
const looked = (report) => report.pages.filter((p) => p.stats.sizes && 'laptop' in p.stats.sizes && 'tablet' in p.stats.sizes).length;

try {
  {
    const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/p1`, base);
    want(report.pages.length === PAGES, `the scan checked all ${PAGES} pages`, report.pages.length);
    want(pagesWith(report) === 3, 'by default, the button only a small laptop shows is found on 3 pages of the layout', pagesWith(report));
    want(looked(report) === 3, 'by default, 3 pages were looked at as a small laptop and a tablet', looked(report));
    want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
  }
  {
    const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/p1`, { ...base, sizesEvery: true });
    want(pagesWith(report) === PAGES, 'with "Every page", the button only a small laptop shows is found on every page', pagesWith(report));
    want(looked(report) === PAGES, 'with "Every page", every page was looked at as a small laptop and a tablet', looked(report));
    want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
  }
  {
    const { report } = await scan(APP, `http://127.0.0.1:${SITE}/p1`, { ...base, sizesEvery: true, phone: false });
    want(pagesWith(report) === 0 && looked(report) === 0, 'with other screen sizes off, "Every page" checks no other sizes', { found: pagesWith(report), looked: looked(report) });
  }
  // The control on the Scan options screen.
  const browser = await chromium.launch();
  try {
    const p = await browser.newPage();
    await p.goto(`http://127.0.0.1:${APP}/#/options`);
    const group = p.getByRole('group', { name: 'Other screen sizes' });
    await group.waitFor({ timeout: 20000 });
    want((await group.getByRole('button', { name: 'A few pages per layout' }).getAttribute('aria-pressed')) === 'true', 'the option starts at "A few pages per layout"');
    await group.getByRole('button', { name: 'Every page' }).click();
    want((await group.getByRole('button', { name: 'Every page' }).getAttribute('aria-pressed')) === 'true', 'it can be set to "Every page"');
    const help = await p.locator('.field', { has: group }).innerText();
    want(/second or two per page/.test(help), 'the help text says what it costs', help);
  } finally {
    await browser.close();
  }
} finally {
  await done();
}
