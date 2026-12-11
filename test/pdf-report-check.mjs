// "PDF report (print or save)": on paper the report is a document of its own, not the app
// screen sent to a printer:
// - nothing of the app is on the paper (no buttons, menus, search boxes, tabs);
// - every problem is opened: why it matters, how to fix, where;
// - every part is in it: problems, what a person must check, broken links, pages;
// - on screen, and after printing, the document is not there.
// Self-contained: starts its own servers on ports 8874-8875. Run `npm run build` first.
// PDF_OUT=<file.pdf> also saves the PDF, to look at.
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { here, serve, serveApp, staticSite, want, done } from './lib.mjs';

const APP = 8874, SITE = 8875;
await serveApp(APP);
await serve(SITE, staticSite(resolve(here, 'sample-site'), SITE));

const browser = await chromium.launch();
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`http://127.0.0.1:${APP}/`);
  await p.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, keyboard: 'off' })));
  await p.reload();
  await p.waitForSelector('.home-hero', { timeout: 20000 });
  await p.fill('#address', `http://127.0.0.1:${SITE}/`);
  await p.click('.toolbar button:has-text("Start check")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await p.waitForSelector('.report-head');

  want((await p.locator('.print-doc').count()) === 0, 'on screen, the paper document is not built');
  await p.click('button:has-text("Download")');
  want((await p.locator('button:has-text("PDF report")').count()) === 1, 'the Download menu offers the PDF report');
  await p.keyboard.press('Escape');

  // What the printer gets.
  await p.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await p.emulateMedia({ media: 'print' });
  const paper = await p.evaluate(() => {
    const seen = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
    const doc = document.querySelector('.print-doc');
    return {
      doc: seen(doc),
      app: seen(document.querySelector('#root')),
      controls: [...document.querySelectorAll('button, input, select, [role=tab]')].filter(seen).length,
      text: doc?.innerText ?? '',
      cards: doc?.querySelectorAll('.pd-card').length ?? 0,
      wide: doc ? doc.scrollWidth <= doc.clientWidth + 1 : false,
    };
  });
  want(paper.doc && !paper.app, 'on paper there is the document, and nothing of the app', { doc: paper.doc, app: paper.app });
  want(paper.controls === 0, 'no buttons, fields or tabs on paper', paper.controls);
  want(paper.cards >= 10 && /WHY IT MATTERS/i.test(paper.text) && /HOW TO FIX/i.test(paper.text), 'every problem is opened: why it matters and how to fix', paper.cards);
  want(/Score by area/i.test(paper.text) && /Fix these first/i.test(paper.text) && /out of 100/i.test(paper.text), 'the first page has the score, the areas and what to fix first');
  for (const part of ['Problems to fix', 'For a person to check', 'Broken links', 'Pages']) want(paper.text.includes(part), `the document has the part "${part}"`);
  want(paper.wide, 'nothing runs off the side of the paper');
  const pdf = await p.pdf({ path: process.env.PDF_OUT || undefined, format: 'Letter', printBackground: true, preferCSSPageSize: true });
  want(pdf.length > 20000, 'a PDF is made', pdf.length);

  // After printing, the screen is the app again.
  await p.emulateMedia({ media: 'screen' });
  await p.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await p.waitForFunction(() => !document.querySelector('.print-doc'));
  want((await p.locator('.report-head').isVisible()), 'after printing, the report screen is back and the document is gone');
  want(errors.length === 0, 'no errors in the app', errors);
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
} finally {
  await browser.close();
  await done();
}
