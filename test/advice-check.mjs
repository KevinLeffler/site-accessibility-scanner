// Small checks from public guidance, on a made-up shop:
// - a role that repeats the element's own (ul role=list, nav role=navigation), not a role that changes it;
// - an <article> with no heading, not one with a heading;
// - alt text that is a run of keywords or over 150 characters, not a plain description;
// - a page address with underscores between words (once per page, not per link);
// - link text under 3 or over 100 characters, not page numbers or icon links with a name;
// - a visible drop-down with more than 10 options and no groups, not one with groups;
// - a radio group with only one radio, not a group of two;
// - the unprefixed mask shorthand with no -webkit-mask next to it (MDN browser-compat-data);
// - a page whose HTML took more than 5 seconds to arrive, not a quick one; the time is kept on the page.
// Self-contained: starts its own servers on ports 8884-8885. Run `npm run build` first.
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8884, SITE = 8885;
await serveApp(APP);
const long = 'A green two person trail tent pitched on a grassy bank beside a quiet mountain lake at dusk, with its door rolled open and a lantern glowing inside the porch';
const options = (n) => Array.from({ length: n }, (_, i) => `<option>Size ${i + 1}</option>`).join('');
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up tent shop: Trail Tent</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>body { font: 18px/1.5 sans-serif; } .icon { width: 20px; height: 20px; mask: url(#m); } .icon2 { width: 20px; height: 20px; -webkit-mask: url(#m); mask: url(#m); }</style></head><body>
<nav role="navigation" class="menu"><ul role="list" class="menu-list"><li><a href="/slow">Slow page</a></li><li><a href="/products/other_tent">Other tent</a></li></ul></nav>
<main>
<h1>Trail Tent</h1>
<div role="list" class="fake-list"><div role="listitem">One</div></div>
<article class="no-heading"><p>Sleeps two. Packs small.</p></article>
<article class="has-heading"><h2>Reviews</h2><p>Great tent.</p></article>
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10" class="stuffed" alt="Trail Tent 2P-Camping - Tents - Shelters-Made-up Shop">
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10" class="too-long" alt="${long}">
<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10" class="fine" alt="Green trail tent by a lake">
<p><a href="/products/trail_tent_2p?page=2" class="page-number">2</a> <a href="/next" class="arrow">&gt;</a> <a href="/cart" class="icon-link" aria-label="Close the cart">&times;</a></p>
<p><a href="/guide" class="long-link">Read our complete guide to choosing, pitching, cleaning and storing a lightweight backpacking tent for every season</a></p>
<label for="size">Size</label> <select id="size" class="flat">${options(12)}</select>
<label for="size2">Size</label> <select id="size2" class="grouped"><optgroup label="Small">${options(6)}</optgroup><optgroup label="Large">${options(6)}</optgroup></select>
<form action="/cart/add"><fieldset><legend>Colour</legend><label><input type="radio" name="Color-1" value="Green" class="lone"> Green</label></fieldset>
<fieldset><legend>Door</legend><label><input type="radio" name="door" value="1"> One</label> <label><input type="radio" name="door" value="2"> Two</label></fieldset></form>
<span class="icon"></span><span class="icon2"></span>
</main></body></html>`;
const SLOW = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up tent shop: slow page</title></head><body><main><h1>Slow page</h1><p>This page takes a while.</p></main></body></html>`;
await serve(SITE, (req, res) => {
  const send = (body) => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : body);
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/slow') return void setTimeout(() => send(SLOW), 5600);
  if (path === '/products/trail_tent_2p') return send(PAGE);
  res.writeHead(404, { 'access-control-allow-origin': '*', 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/products/trail_tent_2p`, { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false, maxPages: 2, speed: 8 });
  const f = (rule) => findings(report, rule);
  const has = (rule, re) => f(rule).some((l) => re.test(l));
  const main = report.pages.find((p) => /trail_tent_2p/.test(p.url));
  const slow = report.pages.find((p) => /\/slow$/.test(p.url));
  want(!!main && !!slow, 'both pages were checked', report.pages.map((p) => p.url));

  want(has('std-role-redundant', /menu-list/) && has('std-role-redundant', /nav/) && !has('std-role-redundant', /fake-list/), 'role="list" on a <ul> and role="navigation" on a <nav> are reported, a role that changes a <div> is not', f('std-role-redundant'));
  want(f('std-article-no-heading').length === 1 && has('std-article-no-heading', /no-heading/), 'an <article> with no heading is reported, one with a heading is not', f('std-article-no-heading'));
  want(has('seo-img-alt-stuffed', /stuffed.*terms joined/) && has('seo-img-alt-stuffed', /too-long.*characters/) && !has('seo-img-alt-stuffed', /fine/), 'keyword-run and over-long alt text are reported, a plain description is not', f('seo-img-alt-stuffed'));
  want(f('seo-url-underscores').length === 1 && has('seo-url-underscores', /trail_tent_2p/), 'the page address with underscores is reported once (not for the link to itself), the other page is not', f('seo-url-underscores'));
  want(has('use-link-text-length', /arrow/) && has('use-link-text-length', /long-link/) && !has('use-link-text-length', /page-number|icon-link/), 'a ">" link and a 110-character link are reported; a page number and a named icon link are not', f('use-link-text-length'));
  want(f('use-select-no-groups').length === 1 && has('use-select-no-groups', /size|flat/), 'a 12-option drop-down with no groups is reported (for review), a grouped one is not', f('use-select-no-groups'));
  want(f('use-single-radio').length === 1 && has('use-single-radio', /Color-1/), 'a radio group with one radio is reported, a group of two is not', f('use-single-radio'));
  const mask = f('compat-css-feature').filter((l) => /mask/.test(l));
  want(mask.length === 1, 'mask without -webkit-mask is reported once, mask next to -webkit-mask is not', mask);

  want(slow?.issues.some((i) => i.rule === 'perf-slow-page' && /took 5\.\d seconds/.test(i.nodes[0].note)) && !main?.issues.some((i) => i.rule === 'perf-slow-page'), 'the page that took over 5 seconds is reported as slow, the quick page is not', { slow: slow?.issues.find((i) => i.rule === 'perf-slow-page')?.nodes, main: main?.stats.downloadMs });
  want(slow?.stats.downloadMs >= 5000 && slow?.stats.downloadMs < 9000 && main?.stats.downloadMs < 3000, 'the download time is kept on each page', { slow: slow?.stats.downloadMs, main: main?.stats.downloadMs });
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await done();
}
