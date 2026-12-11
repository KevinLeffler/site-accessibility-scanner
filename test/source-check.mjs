// Checks on the page's code that used to miss places, on a made-up shop:
// - a <style> block inside a div in the body is reported, and called an HTML error (gap 7);
// - charset on an inline script is reported (gap 11);
// - "as" on a prefetch link is reported, also after a script whose text holds "<!--" (gap 14);
// - more than one level-1 heading is reported on the home page and on a listing page,
//   hidden ones too, and a level-1 heading that comes after another heading (gap 21);
// - a style="..." attribute whose declaration mixes a CSS-wide keyword with other values,
//   or has a wrong value, is reported (gap 23);
// - a style file of the shop platform, on the shop's own address, is reported as another
//   company's code (gap 24);
// - every browser-prefixed property and at-rule in every style file is listed, saying which
//   have the standard form next to them (gap 26).
// Self-contained: starts its own servers on ports 8867-8868. Run `npm run build` first.
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8867, SITE = 8868;
await serveApp(APP);
const head = (title, more = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="A made-up shop that sells paper kites, string and tails for windy days at the beach.">
<script>var opener = "<!--"; /* a comment start inside a script is not a comment */</script>
<link rel="stylesheet" href="/assets/theme.css"><link rel="stylesheet" href="/assets/extra.css">
<link rel="prefetch" as="document" href="/collections/kites">
<script charset="utf-8">window.shopReady = true;</script>
<!-- end of the shop head -->
${more}</head>`;
const PAGES = {
  '/': head('Made-up kite shop: home') + `<body>
<header><h1 class="logo"><a href="/">Made-up kite shop</a></h1></header>
<main>
<div class="banner"><h1>Kites for every wind</h1><style>.banner { color: #111; }</style></div>
<div class="slides"><div class="slide" hidden><h1>Winter sale</h1></div></div>
<p style="margin: inherit 4px; color: #111">Paper kites, string and tails.</p>
<p style="padding: 4px 8px; font-weight: heavy">Made by hand.</p>
<a href="/collections/kites">All kites</a> <a href="/policies/shipping">Shipping</a>
</main></body></html>`,
  '/collections/kites': head('Kites: made-up kite shop') + `<body>
<main>
<h2 class="eyebrow">Shop</h2>
<h1>Kites</h1>
<ul><li><h1 class="card-title">Box kite</h1></li></ul>
<a href="/">Home</a>
</main></body></html>`,
  '/policies/shipping': head('Shipping: made-up kite shop', '<link rel="stylesheet" href="/cdn/shopifycloud/storefront/assets/policy-0000.css">') + `<body>
<main><h1>Shipping</h1><p>We ship kites in tubes.</p><a href="/">Home</a></main></body></html>`,
};
const CSS = {
  '/assets/theme.css': `body { margin: 0; font: 18px/1.5 sans-serif; color: #111; background: #fff; }
.a { -webkit-transition: color .2s; transition: color .2s; }
.b { -webkit-user-select: none; }
.c { -moz-appearance: none; appearance: none; }
@-webkit-keyframes spin { to { transform: rotate(1turn); } }
@keyframes spin { to { transform: rotate(1turn); } }
`,
  '/assets/extra.css': `.d { -webkit-box-shadow: 0 0 2px #000; box-shadow: 0 0 2px #000; }
.e { -ms-flex: 1; }
`,
  '/cdn/shopifycloud/storefront/assets/policy-0000.css': `.policy { colr: red; margin: 0 0 0 0 0; }
`,
};
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (CSS[path] != null) return res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/css' }).end(CSS[path]);
  const body = PAGES[path];
  if (body == null) return res.writeHead(404, { 'access-control-allow-origin': '*', 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
  res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : body);
});

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false });
  const on = (rule, path) => findings(report, rule).filter((l) => l.split(' | ')[0] === `http://127.0.0.1:${SITE}${path}`);
  const home = (rule) => on(rule, '/');
  want(report.pages.length === 3, 'the scan checked the 3 pages', report.pages.map((p) => p.url));

  // gap 7
  want(home('std-style-in-body').length === 1, 'a <style> block inside a div in the body is reported', home('std-style-in-body'));
  const styleRule = report.pages[0].issues.find((i) => i.rule === 'std-style-in-body');
  want(/not valid HTML|HTML error/i.test((styleRule?.title ?? '') + ' ' + (styleRule?.why ?? '')) && /validator/i.test(styleRule?.why ?? ''), 'and the finding says it is an HTML error', styleRule && { title: styleRule.title, why: styleRule.why });

  // gap 11
  want(home('std-script-charset').length === 1 && /charset/i.test(home('std-script-charset')[0]), 'charset on an inline script is reported once', home('std-script-charset'));
  // gap 14
  want(home('std-link-as-not-preload').length === 1 && /prefetch/.test(home('std-link-as-not-preload')[0]), '"as" on a prefetch link is reported once', home('std-link-as-not-preload'));

  // gap 21
  const h1Home = home('seo-multiple-h1');
  want(h1Home.length === 3 && h1Home.some((l) => /hidden/i.test(l)), 'all 3 level-1 headings of the home page are reported, the hidden one too', h1Home);
  const h1List = on('seo-multiple-h1', '/collections/kites');
  want(h1List.length === 2, 'both level-1 headings of the listing page are reported', h1List);
  want(h1List.some((l) => /after/i.test(l)), 'and the listing page says its level-1 heading comes after another heading', h1List);
  want(on('seo-multiple-h1', '/policies/shipping').length === 0, 'a page with one level-1 heading at the top is fine', on('seo-multiple-h1', '/policies/shipping'));

  // gap 23
  const inline = home('std-css-invalid-value');
  want(inline.some((l) => /margin/.test(l) && /inherit/.test(l)), 'a style attribute that mixes "inherit" with another value is reported', inline);
  want(inline.some((l) => /font-weight/.test(l) && /heavy/.test(l)), 'a style attribute with a wrong value is reported', inline);
  want(inline.every((l) => /style attribute/i.test(l)), 'and the finding says it is in a style attribute', inline);

  // gap 24
  const other = on('std-css-other-company', '/policies/shipping');
  want(other.some((l) => /policy-0000\.css/.test(l) && /colr/.test(l)), "the shop platform's own style file is reported as another company's code", other);
  want(findings(report, 'std-css-unknown-property').every((l) => !/policy-0000/.test(l)), 'and not as the shop owner\'s own mistake', findings(report, 'std-css-unknown-property'));

  // gap 26
  const pre = findings(report, 'std-css-vendor-prefix');
  const has = (s) => pre.filter((l) => l.includes(s));
  want(has('-webkit-transition').length === 1 && /standard transition is next to it/i.test(has('-webkit-transition')[0]), 'a prefixed property with the standard one next to it is listed, and says so', has('-webkit-transition'));
  want(has('-webkit-user-select').length === 1 && /no standard user-select/i.test(has('-webkit-user-select')[0]), 'a prefixed property with no standard one is listed, and says so', has('-webkit-user-select'));
  want(has('@-webkit-keyframes').length === 1, 'a prefixed at-rule is listed', pre);
  want(has('extra.css').length === 2 && has('theme.css').length === 4, 'every prefixed item in every style file is counted (4 in one file, 2 in the other)', pre);
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await done();
}
