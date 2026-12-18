// False alarms found by checking a real scan against the real pages. Each one is rebuilt
// here on a made-up site, next to a real fault of the same kind that must still be found:
// - Tab stops: closed <details>, a hidden radio drawn by its label, a row that scrolls;
// - a lone radio in a part that is switched off; role="list" on a list without bullets;
// - a second h1 that is display: none; a word cut by a tag or a soft hyphen;
// - contrast over a colour fade and of text for screen readers only;
// - a CSS line with a plain fallback before it; a wide table the page's script makes
//   scrollable just after loading; a sign-in hand-over step; a page that was slow once.
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8883, PORT = 8884;
const SITE = `http://alarm.localhost:${PORT}`;
const CORS = { 'access-control-allow-origin': '*' };
const head = (title, extra = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}.pill{display:inline-block;padding:8px 14px;border:1px solid #333}body{font:16px sans-serif;color:#1f1f1f;background:#fff}${extra}</style></head><body>`;
const wideTable = (n) => `<div id="wide${n}" style="overflow:auto;width:300px"><table style="width:900px"><tr><th>Size</th><th>Chest</th><th>Waist</th><th>Hip</th></tr><tr><td>Small</td><td>90 cm</td><td>76 cm</td><td>92 cm</td></tr></table></div>`;

const pages = {
  '/': head('Made-up alarm shop', '.old{color:#333;color:color-mix(in srgb,#333,#000)}.new{background-color:color-mix(in srgb,#fff,#eee)}') + `
<main><h1>Made-up alarm shop</h1><h1 style="display:none">Your basket is empty</h1>
<p><a href="/real.html">Real faults</a> <a href="/chart.html">Size chart</a> <a href="/slow.html">Slow once</a> <a href="/oauth/authorize?client_id=7&amp;redirect_uri=%2Fback&amp;response_type=code&amp;state=x">Sign in</a></p>
<details><summary>Colour filter</summary><p><input type="checkbox" id="f1"> <label for="f1">Red</label> <a href="/real.html">More filters</a></p></details>
<fieldset><legend>Size</legend><input class="vh" type="radio" name="size" id="s1" checked><label class="pill" for="s1">Small</label> <input class="vh" type="radio" name="size" id="s2"><label class="pill" for="s2">Large</label></fieldset>
<fieldset hidden><legend>Colour</legend><input type="radio" name="colour" id="c1" checked><label for="c1">Blue</label></fieldset>
<div style="overflow-x:auto;overflow-y:hidden;width:300px;white-space:nowrap">${Array.from({ length: 12 }, (_, i) => `<button type="button" style="width:90px;height:60px">Picture ${i + 1}</button>`).join('')}</div>
<ul role="list" style="list-style:none;padding:0"><li>Tents</li><li>Stoves</li></ul>
<p><span style="float:left;font-size:2em">R</span>ainproof jackets for every moun&shy;tain walk.</p>
<p style="background-image:linear-gradient(rgb(247,245,242),rgb(232,236,240));padding:8px"><span>S</span> <span class="vh" style="color:#eee">Variant sold out or unavailable</span></p>
<p class="old">Old and new colour.</p><p class="new">Only new colour.</p>
</main></body></html>`,
  '/real.html': head('Real faults') + `
<main><h1>Real faults</h1><h1>A second heading that shows</h1>
<p><a href="/">Home</a></p>
<nav role="navigation" aria-label="Hidden menu" style="position:absolute;left:-9999px"><a href="/chart.html">Menu link nobody sees</a></nav>
<p><input type="radio" name="alone" id="a1"> <label for="a1">The only choice</label></p>
<p style="background-image:linear-gradient(rgb(255,255,255),rgb(40,40,40));padding:8px;color:rgb(150,150,150)">Grey words on a fade from white to dark.</p>
<p>These jackettz are warm.</p>
${wideTable(2)}
</main></body></html>`,
  '/chart.html': head('Size chart') + `
<main><h1>Size chart</h1><p><a href="/">Home</a></p>${wideTable(1)}
<script>document.addEventListener('DOMContentLoaded', function () { setTimeout(function () { var d = document.getElementById('wide1'); d.setAttribute('tabindex', '0'); d.setAttribute('role', 'region'); d.setAttribute('aria-label', 'Sizes'); }, 200); });</script>
</main></body></html>`,
  '/slow.html': head('Slow once') + '<main><h1>Slow once</h1><p><a href="/">Home</a></p></main></body></html>',
};
let slowAsked = 0, stepAsked = 0;
await serveApp(APP);
await serve(PORT, async (req, res) => {
  const url = new URL(req.url, SITE);
  if (url.pathname === '/robots.txt') return res.writeHead(200, { ...CORS, 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
  if (url.pathname === '/oauth/authorize') { stepAsked++; return res.writeHead(200, { ...CORS, 'content-type': 'text/html' }).end('<!doctype html><html><head><script>setTimeout(function(){location.href="/login"},50)</script></head><body></body></html>'); }
  if (url.pathname === '/slow.html' && req.method === 'GET' && ++slowAsked === 1) await new Promise((r) => setTimeout(r, 5600));
  const body = pages[url.pathname];
  if (!body) return res.writeHead(404, { ...CORS, 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
  res.writeHead(200, { ...CORS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body);
});

const { report, errors } = await scan(APP, SITE + '/', { keyboard: 'on', checkLinks: false, sitemap: false, pdfs: false });
const on = (rule, path) => findings(report, rule).filter((l) => l.startsWith(SITE + path + ' |'));
const urls = report.pages.map((p) => p.url);
want(errors.length === 0, 'the scan ran without an error', errors);
want(['/', '/real.html', '/chart.html', '/slow.html'].every((p) => urls.includes(SITE + p)), 'the four real pages were checked', urls);

want(stepAsked > 0 && !urls.some((u) => u.includes('/oauth/')), 'a sign-in hand-over step is asked for but is not counted as a page', urls);
want(on('kb-hidden-focus', '/').length === 0, 'no "focus on something you cannot see" for closed details, label-drawn radios or a row that scrolls', on('kb-hidden-focus', '/'));
want(on('kb-hidden-focus', '/real.html').some((l) => /Menu link nobody sees/.test(l)), 'a link in a menu parked off the screen is still found', findings(report, 'kb-hidden-focus'));
want(on('use-single-radio', '/').length === 0, 'a lone radio in a switched-off part is not a "choice of one"', on('use-single-radio', '/'));
want(on('use-single-radio', '/real.html').length === 1, 'a lone radio people can see still is', on('use-single-radio', '/real.html'));
want(on('std-role-redundant', '/').length === 0, 'role="list" on a list without bullets is left alone', on('std-role-redundant', '/'));
want(on('std-role-redundant', '/real.html').some((l) => /navigation/.test(l)), 'role="navigation" on <nav> is still listed', on('std-role-redundant', '/real.html'));
want(on('seo-multiple-h1', '/').length === 0, 'an h1 that is display: none does not make "more than one h1"', on('seo-multiple-h1', '/'));
want(on('seo-multiple-h1', '/real.html').length === 2, 'two h1s that show still do', on('seo-multiple-h1', '/real.html'));
const spell = findings(report, 'use-spelling').join('\n');
want(!/ainproof|\bmoun\b|\btain\b/.test(spell), 'a word cut by a tag or a soft hyphen is not a typo', spell);
want(/jackettz/.test(spell), 'a real typo is still found', spell);
const contrastHome = [...on('color-contrast', '/'), ...on('color-contrast-enhanced', '/')];
want(contrastHome.length === 0, 'dark text over a pale colour fade passes, and text for screen readers only is not judged', contrastHome);
const fade = report.pages.find((p) => p.url === SITE + '/real.html').issues.filter((i) => /^color-contrast/.test(i.rule) && i.nodes.some((n) => /Grey words/.test(n.html)));
want(fade.length > 0 && fade.every((i) => i.kind === 'review' && i.severity === 'moderate'), 'text over a fade from light to dark is for a person to check, as Medium, not a High failure', fade.map((i) => [i.rule, i.kind, i.severity]));
const css = report.pages.find((p) => p.url === SITE + '/').issues.filter((i) => i.rule === 'compat-css-feature').flatMap((i) => i.nodes.map((n) => n.html));
want(css.length === 1 && /^background-color: color-mix/.test(css[0]), 'color-mix() with a plain line before it is fine; without one it is still listed', css);
want(on('scrollable-region-focusable', '/chart.html').length === 0, 'a wide table the page\'s own script makes scrollable just after loading is not reported', on('scrollable-region-focusable', '/chart.html'));
want(on('scrollable-region-focusable', '/real.html').length > 0, 'a wide table nothing makes scrollable still is', findings(report, 'scrollable-region-focusable'));
want(slowAsked >= 2 && on('perf-slow-page', '/slow.html').length === 0, 'a page that was slow once is asked for again and not called slow', [slowAsked, on('perf-slow-page', '/slow.html')]);
await done();
