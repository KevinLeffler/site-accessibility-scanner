// Four false alarms seen on a real shop, each on a made-up page that shows the same pattern:
// - colours are read once the page has settled: text that fades in on load, and a filter panel
//   that fades in when its folded section opens, are not reported in the grey of a half-done
//   fade; an animation that never ends is still reported as moving content;
// - "link shown by colour only" is about links inside a sentence: a product card's title link
//   next to a price is not reported, a link inside a sentence is;
// - price-range filter boxes (with "Mobile" in their id) are not personal-info fields; a real
//   first-name field and a mobile-phone field are;
// - a link to ANOTHER site that answers 400, 401, 403, 405, 429 or 999 to a program is "could
//   not be confirmed", never broken; 404 and 410 stay broken; links on the site itself stay as they are.
// Self-contained: starts its own servers on ports 8880-8881. Run `npm run build` first.
import { rolldown } from 'rolldown';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { here, serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8880, SITE = 8881;
await serveApp(APP);
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up tent shop: tents</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 18px/1.5 sans-serif; color: #222; background: #fff; }
  a { color: #222; text-decoration: none; }
  a:hover { color: #222; }
  @keyframes fade-in { from { opacity: 0.15; } to { opacity: 1; } }
  @keyframes slide { from { transform: translateX(0); } to { transform: translateX(-200px); } }
  .intro { animation: fade-in 30s linear; }
  details[open] > .panel { animation: fade-in 30s ease; }
  .ticker { width: 400px; height: 40px; overflow: hidden; }
  .ticker span { display: block; width: 600px; animation: slide 6s linear infinite; }
  .card-body { display: block; }
  .card-title { font-weight: 400; }
  .badge { display: inline-block; padding: 0 4px; }
</style></head><body>
<main>
<h1>Tents</h1>
<p class="intro">Every tent here was slept in by our staff before it went on sale.</p>
<div class="ticker"><span>Free shipping on orders over fifty dollars this week only</span></div>
<form action="/collections/tents">
  <h2>Filter</h2>
  <details class="filter">
    <summary>Brand</summary>
    <div class="panel"><label class="filter-label"><input type="checkbox" name="filter.p.vendor" value="Ridge"> Ridge Tents (4)</label></div>
  </details>
  <details class="filter">
    <summary>Price</summary>
    <div class="panel">
      <label for="Mobile-Filter-Price-GTE">From</label> <input type="text" inputmode="decimal" name="filter.v.price.gte" id="Mobile-Filter-Price-GTE">
      <label for="Mobile-Filter-Price-LTE">To</label> <input type="text" inputmode="decimal" name="filter.v.price.lte" id="Mobile-Filter-Price-LTE">
    </div>
  </details>
</form>
<form action="/account">
  <h2>Your details</h2>
  <p><label for="FirstName">First name</label> <input type="text" id="FirstName" name="customer[first_name]"></p>
  <p><label for="MobilePhone">Mobile phone</label> <input type="text" id="MobilePhone" name="mobile_phone"></p>
</form>
<h2>Our tents</h2>
<ul class="grid">
  <li class="card"><div class="card-body"><a href="/products/trail-tent" class="card-title">Trail Tent Two Person</a><span class="price">$199.00</span> <span class="badge">Sale</span> <a href="/products/trail-tent" class="card-add" aria-label="Choose options: Trail Tent Two Person">Choose options</a></div></li>
  <li class="card"><div class="card-body"><a href="/products/ridge-tent" class="card-title">Ridge Tent Four Person</a> <span class="price">$349.00</span></div></li>
</ul>
<p>Please read our <a href="/pages/returns" class="in-text">returns policy</a> before you send a tent back to us.</p>
</main></body></html>`;
await serve(SITE, (req, res) => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : PAGE));

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false, maxPages: 1 });
  const contrast = [...findings(report, 'color-contrast'), ...findings(report, 'color-contrast-enhanced')];
  want(!contrast.some((l) => /intro|filter-label|panel/.test(l)), 'text that fades in (on load, or as a folded filter opens) is not reported in the grey of a half-done fade', contrast);
  const moving = findings(report, 'a11y-motion-no-pause');
  want(moving.some((l) => /ticker/.test(l)), 'an animation that never ends is still reported as moving content', moving);

  const colourOnly = [...findings(report, 'a11y-link-colour-only'), ...findings(report, 'link-in-text-block')];
  want(!colourOnly.some((l) => /card-title|card-add/.test(l)), 'a product card title link next to a price is not "a link inside text"', colourOnly);
  want(colourOnly.some((l) => /in-text/.test(l)), 'a link inside a sentence with the same colour as the words around it is reported', colourOnly);

  const auto = findings(report, 'a11y-autocomplete-missing');
  want(!auto.some((l) => /Price/.test(l)), 'price-range filter boxes are not personal-info fields', auto);
  want(auto.some((l) => /FirstName/.test(l)) && auto.some((l) => /MobilePhone/.test(l)), 'a first-name field and a mobile-phone field with no autocomplete are reported', auto);
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));

  // Links to other sites that will not answer a program (no network needed: the report is built from answers).
  const out = mkdtempSync(join(tmpdir(), 'sitescan-alarms-'));
  const bundle = await rolldown({ input: { report: resolve(here, '..', 'src', 'shared', 'report.ts') }, logLevel: 'silent' });
  await bundle.write({ dir: out, format: 'esm' });
  const { makeReport, finalizeReport } = await import(pathToFileURL(join(out, 'report.js')).href);
  const settings = { maxPages: 0, wcagLevel: 'AA', standard: 'wcag22', speed: 1, categories: ['links'], bestPractices: true, runScripts: false, checkLinks: true };
  const r = makeReport('url', 'https://www.example.com/', settings);
  const answers = {
    'https://social.example.net/share?u=1': { status: 400 },
    'https://pins.example.org/pin/create': { status: 405 },
    'https://jobs.example.org/company/shop': { status: 999 },
    'https://chat.example.org/shop': { status: 200, note: 'answered 403 (blocks link checkers)' },
    'https://video.example.org/shop': { status: 429 },
    'https://members.example.org/': { status: 401 },
    'https://gone.example.org/old': { status: 404 },
    'https://gone.example.org/older': { status: 410 },
    'https://www.example.com/missing': { status: 400 },
    'https://help.example.com/private': { status: 403 },
    'https://www.example.com/locked': { status: 200, note: 'answered 403 (blocks link checkers)' },
  };
  const links = Object.keys(answers).map((href, i) => ({ href, text: 'Link ' + i, selector: `a.l${i}`, html: `<a class="l${i}">`, type: 'a' }));
  r.pages.push({ url: 'https://www.example.com/', title: 'Home', scannedAt: new Date().toISOString(), status: 200, issues: [], links, stats: { elements: 1, images: 0, links: links.length, forms: 0 } });
  r.linkStatus = answers;
  finalizeReport(r);
  const hrefs = (rule) => r.pages[0].issues.filter((i) => i.rule === rule).flatMap((i) => i.nodes.map((n) => n.note.split(' -> ')[0])).sort();
  want(JSON.stringify(hrefs('link-unreachable')) === JSON.stringify(['https://chat.example.org/shop', 'https://jobs.example.org/company/shop', 'https://members.example.org/', 'https://pins.example.org/pin/create', 'https://social.example.net/share?u=1', 'https://video.example.org/shop']),
    'other sites answering 400, 401, 403, 405, 429 or 999 are "could not be confirmed"', hrefs('link-unreachable'));
  const unconfirmed = r.pages[0].issues.find((i) => i.rule === 'link-unreachable');
  want(unconfirmed?.kind === 'review' && /would not tell a program/.test(unconfirmed.nodes[0].note), 'they are for a person to look at, and say the other site would not tell a program', unconfirmed?.nodes[0]);
  want(JSON.stringify(hrefs('link-broken')) === JSON.stringify(['https://gone.example.org/old', 'https://gone.example.org/older', 'https://help.example.com/private', 'https://www.example.com/missing']),
    '404 and 410 stay broken, and so do links on the site itself (and its sub-sites); a page of the site itself that blocks link checkers stays fine', hrefs('link-broken'));
} finally {
  await done();
}
