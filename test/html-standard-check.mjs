// HTML that breaks the WHATWG HTML standard, on a made-up shop page (checked on the HTML the server sent):
// - parse errors: an end tag with nothing open, an element still open when its parent ends, a
//   paragraph cut off by a block while a <span> in it is open, a heading started inside a heading,
//   a character code with no ";", the same attribute twice; NOT the harmless browser-only noise
//   ("a < b" in text, an XML line);
// - content model: a heading inside a heading, a <div> inside an <h2> and inside a <span>;
// - attributes: unknown ones on <script> and <link>, defer on an inline script and on a module,
//   disabled on a div with role=button, scope on a <td>, autocomplete="off" on a hidden field, a
//   media value that is not a media query, a <meta> with only an id and data;
// - whose code it is, where the page marks it (a Shopify app block, the platform's page head);
// - and none of these for the correct forms next to them.
// Self-contained: starts its own servers on ports 8882-8883. Run `npm run build` first.
import { serve, serveApp, scan, want, done } from './lib.mjs';

const APP = 8882, SITE = 8883;
await serveApp(APP);
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up lantern shop: lanterns</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta property="og:title" content="Lanterns">
<script>window.performance.mark('shopify.content_for_header.start');</script>
<meta id="pay-config" data-shop="77" data-mode="live">
<script>window.performance.mark('shopify.content_for_header.end');</script>
<link rel="stylesheet" href="/wide.css" media="screen and (min-width 750px)">
<link rel="stylesheet" href="/good.css" media="screen and (min-width: 750px)">
<link rel="buy" href="/buy/1" payment="cards">
<link rel="preload" href="/good.css" as="style" crossorigin>
<!-- BEGIN app block: shopify://apps/made-up-seo-app/blocks/app-embed/1234 -->
<script type="application/ld+json" author="made-up-seo-app">{"@type":"Store"}</script>
<!-- END app block -->
<script defer>window.shopReady = true;</script>
<script type="module" defer src="/loader.js"></script>
<script src="/app.js" defer data-app="1" nonce="abc"></script>
</head><body><main>
<h1>Lanterns</h1>
<h2 class="title-with-div"><div>Camp lanterns</div></h2>
<h2 class="outer">Lanterns <span><h3 class="inner">for tents</h3></span></h2>
<h2 class="starts">Gas<h3 class="started">and oil</h3></h2>
<p class="cut">Bright and <span class="never-closed">light<div class="cutter">One charge lasts a week.</div></span></p>
<div class="box"><slot name="badge">New</div>
<span class="wrap"><div class="in-span">Free returns</div></span>
<p>Fish &copy2026 and chips. Price: 5 < 10. <?xml version="1.0"?></p>
<p class="twice" class="again">Sold out.</p>
</h4>
<div role="button" disabled class="pay-skeleton">Pay now</div>
<button disabled>Buy</button>
<table><tr><th scope="row">Weight</th><td scope="row" class="cell">200 g</td></tr></table>
<form action="/returns"><input type="hidden" name="token" value="x1" autocomplete="off"><input type="hidden" name="order" value="2" autocomplete="shipping street-address"></form>
</main></body></html>`;
await serve(SITE, (req, res) => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : PAGE));

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false, maxPages: 1, phone: false });
  // Each place as "selector | note | html".
  const f = (rule) => report.pages.flatMap((pg) => pg.issues.filter((i) => i.rule === rule).flatMap((i) => i.nodes.map((n) => `${n.selector} | ${n.note ?? ''} | ${n.html}`)));
  const has = (rule, re) => f(rule).some((l) => re.test(l));

  want(has('std-html-stray-end-tag', /<\/h4> with no open/) && has('std-html-stray-end-tag', /<\/p> with no open <p>/), 'end tags with nothing open to close are reported', f('std-html-stray-end-tag'));
  want(has('std-html-unclosed-element', /<slot> is still open when <\/div>/), 'an element still open when its parent ends is reported', f('std-html-unclosed-element'));
  want(has('std-html-unclosed-element', /<div> closes the open <p>, but <span> inside it/), 'a paragraph cut off by a block while a <span> in it is open is reported', f('std-html-unclosed-element'));
  want(has('std-html-heading-in-heading', /<h3> starts inside <h2>/) && has('std-html-heading-in-heading', /<h3> is inside <h2>/), 'a heading started inside a heading, and one nested in a heading, are reported', f('std-html-heading-in-heading'));
  want(has('std-html-block-in-phrasing', /<div> is inside <h2>/) && has('std-html-block-in-phrasing', /<div> is inside <span>/), 'a <div> inside an <h2> and inside a <span> is reported', f('std-html-block-in-phrasing'));
  want(f('std-html-char-ref').length === 1 && has('std-html-char-ref', /&copy2/), 'a character code with no ; is reported, with the code shown', f('std-html-char-ref'));
  want(f('std-html-syntax').length === 1 && has('std-html-syntax', /same attribute twice/), 'the same attribute twice is reported, and "a < b" in text and an XML line are not', f('std-html-syntax'));
  const parseRule = report.pages[0].issues.find((i) => i.rule === 'std-html-stray-end-tag');
  want(parseRule?.category === 'standards' && parseRule?.severity === 'minor' && /Line \d+/.test(parseRule.nodes[0].note), 'parse errors are low-priority code-standards findings with a line number', parseRule && { category: parseRule.category, severity: parseRule.severity, note: parseRule.nodes[0].note });

  want(has('std-attr-unknown', /<script> has no "author"/) && has('std-attr-unknown', /<link> has no "payment"/) && f('std-attr-unknown').length === 2, 'unknown attributes on a JSON-LD script and a buy link are reported, and nothing else (og: property, nonce, data-, crossorigin)', f('std-attr-unknown'));
  want(has('std-script-defer-inline', /defer on a script with no src/) && has('std-script-defer-inline', /module script/) && f('std-script-defer-inline').length === 2, 'defer on an inline script and on a module script are reported, defer on a normal file script is not', f('std-script-defer-inline'));
  want(has('std-attr-disabled-not-control', /pay-skeleton|role="button"/) && f('std-attr-disabled-not-control').length === 1 && has('std-attr-disabled-not-control', /aria-disabled/), 'disabled on a div with role=button is reported (use aria-disabled), on a real button it is not', f('std-attr-disabled-not-control'));
  want(f('std-td-scope').length === 1, 'scope on a <td> is reported, on a <th> it is not', f('std-td-scope'));
  want(f('std-hidden-autocomplete').length === 1 && has('std-hidden-autocomplete', /"off"/), 'autocomplete="off" on a hidden field is reported, an autofill name is not', f('std-hidden-autocomplete'));
  want(f('std-media-invalid').length === 1 && has('std-media-invalid', /min-width 750px/), 'a media value that is not a media query is reported, a valid one is not', f('std-media-invalid'));
  want(f('std-meta-empty').length === 1 && has('std-meta-empty', /pay-config/), 'a <meta> with only an id and data is reported, an og: property tag is not', f('std-meta-empty'));
  want(has('std-attr-unknown', /Another company's code: added by the app "made-up-seo-app"/) && has('std-meta-empty', /Another company's code: added by the site platform/) && !has('std-attr-unknown', /<link> has no "payment".*Another company|Another company.*<link> has no "payment"/),
    'findings say whose code they are where the page marks it (an app block, the platform\'s page head), and nothing elsewhere', [...f('std-attr-unknown'), ...f('std-meta-empty')]);
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await done();
}
