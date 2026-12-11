// What a sighted person sees against what assistive tech reads out, on a made-up shop page.
// WCAG 2.5.3 Label in Name (a11y-label-not-in-name):
// - a cart link whose count is hidden from assistive tech, with other words in hidden text, is reported;
// - a filter checkbox whose name is built from a hidden copy and the visible label (count hidden) is reported;
// - an icon-only button, a cross that closes, a name that only adds words after the visible ones,
//   and a plainly labelled field are not.
// WCAG 2.4.4 / F63 (a11y-same-link-different-place):
// - two product cards with the same name and text that go to different pages are reported;
// - one link repeated to the same page, and links with the same words in different sentences, are not.
// Self-contained: starts its own servers on ports 8865-8866. Run `npm run build` first.
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8865, SITE = 8866;
await serveApp(APP);
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up tent shop</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 18px/1.5 sans-serif; color: #111; background: #fff; }
  a, button { display: inline-block; min-width: 44px; min-height: 44px; color: #0a3d91; }
  .visually-hidden { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  ul { list-style: none; padding: 0; }
</style></head><body>
<header>
  <a href="/cart" class="cart-link">Cart <span aria-hidden="true">(3)</span><span class="visually-hidden">three items</span></a>
  <a href="/bag" class="bag-link">Bag<span class="visually-hidden">, 2 items</span></a>
  <button type="button" class="search-button"><svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20"><circle cx="8" cy="8" r="6" stroke="#111" fill="none"/></svg><span class="visually-hidden">Search</span></button>
  <button type="button" class="close-button"><span aria-hidden="true">&times;</span><span class="visually-hidden">Close</span></button>
</header>
<main>
<h1>Tents</h1>
<form action="/collections/tents">
  <h2>Filter</h2>
  <input type="checkbox" id="f-tents" aria-labelledby="f-tents-copy f-tents-label">
  <label for="f-tents" id="f-tents-label">Tents <span aria-hidden="true">(12)</span></label>
  <span id="f-tents-copy" class="visually-hidden">Product type: Tents</span>
  <p><label for="email">Email</label> <input type="email" id="email" name="email" autocomplete="email"></p>
</form>
<h2>Our tents</h2>
<ul class="grid">
  <li class="card"><a href="/products/trail-tent-green" class="twin">Trail Tent</a> <span>$199</span></li>
  <li class="card"><a href="/products/trail-tent-blue" class="twin">Trail Tent</a> <span>$199</span></li>
  <li class="card"><a href="/products/gift-card" class="same">Gift card</a> <span>From $25</span></li>
  <li class="card"><a href="/products/gift-card" class="same">Gift card</a> <span>From $25</span></li>
</ul>
<p>Our tents are made to last. <a href="/about/tents" class="more">How we test</a></p>
<p>Our stoves are made to last too. <a href="/about/stoves" class="more">How we test</a></p>
</main></body></html>`;
await serve(SITE, (req, res) => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : PAGE));

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false, maxPages: 1 });
  const lin = findings(report, 'a11y-label-not-in-name');
  const has = (list, s) => list.filter((l) => l.includes(s));
  want(has(lin, 'cart-link').length === 1 && /Cart \(3\)/.test(has(lin, 'cart-link')[0]) && /three items/.test(has(lin, 'cart-link')[0]), 'the cart link whose count is hidden and replaced by other words is reported, with both texts', lin);
  want(has(lin, 'f-tents').length === 1 && /Tents \(12\)/.test(has(lin, 'f-tents')[0]), 'the filter checkbox whose name leaves out the visible count is reported', lin);
  want(lin.length === 2, 'nothing else is reported: not the icon-only button, the cross, the name with words added after, or the labelled field', lin);
  const rule = report.pages[0]?.issues.find((i) => i.rule === 'a11y-label-not-in-name');
  want(rule?.kind === 'violation' && rule?.standards?.includes('WCAG 2.1 A 2.5.3'), 'it is a violation of WCAG 2.5.3 (level A)', rule && { kind: rule.kind, standards: rule.standards });

  const twin = findings(report, 'a11y-same-link-different-place');
  want(has(twin, 'trail-tent-green').length === 1 && has(twin, 'trail-tent-blue').length === 1, 'both product cards with the same name and text that go to different pages are reported', twin);
  want(twin.length === 2, 'the gift card repeated to the same page and "How we test" in different sentences are not', twin);
  const f63 = report.pages[0]?.issues.find((i) => i.rule === 'a11y-same-link-different-place');
  want(f63?.standards?.includes('WCAG 2.0 A 2.4.4') && f63?.wcagLevel !== 'AAA', 'it is reported under WCAG 2.4.4 at level A', f63?.standards);
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await done();
}
