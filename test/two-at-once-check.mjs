// Two pages checked at the same time (speed 3 and faster) must give the same report as one
// page at a time. A made-up shop of 13 pages, each with things the focus and keyboard checks
// find (focus outline taken away, a menu that is hidden but can still be reached by Tab, a
// sub-menu that only opens on hover), pictures (one missing) and a broken link. Scanned at
// speed 1 (one page at a time) and speed 8 (two at a time); the reports are compared: the same
// pages, the same findings on each page, the same answers for every link. Order and times are
// ignored. Also checks that the second place really was used, and that no frame of a page
// being checked is ever shown in the second place.
// Self-contained: starts its own servers on ports 8902-8903. Run `npm run build` first.
import { serve, serveApp, scan, want, done } from './lib.mjs';

const APP = 8902, SITE = 8903;
await serveApp(APP);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');

// Layouts with at most 3 pages each, so every page gets the full checks either way.
const LAYOUTS = { home: ['/'], tea: ['/tea/green.html', '/tea/black.html', '/tea/white.html'], cup: ['/cups/small.html', '/cups/large.html', '/cups/travel.html'], blog: ['/blog/brewing.html', '/blog/storing.html', '/blog/water.html'], help: ['/help/shipping.html', '/help/returns.html', '/help/contact.html'] };
const ALL = Object.values(LAYOUTS).flat();
const nav = `<nav aria-label="Shop"><ul class="menu">${ALL.map((u, i) => `<li${i % 4 === 1 ? ' class="has-sub"' : ''}><a class="plain" href="${u}">${u.replace(/\W+/g, ' ').trim() || 'Home'}</a>${i % 4 === 1 ? `<ul class="sub"><li><a href="${u}#more">More ${i}</a></li></ul>` : ''}</li>`).join('')}</ul></nav>`;
const CSS = `.sub{display:none} .has-sub:hover .sub{display:block}
.drawer{position:absolute;left:-9999px;top:0} .grid img{width:40px;height:40px}`;
// In a style file the checked page cannot read, so only real keyboard focus tells whether the
// focus look changes: the part two frames could disturb in each other.
const FOCUS_CSS = `a.plain:focus{outline:none} button.flat:focus{outline:none;box-shadow:none} button.ring:focus{outline:3px solid #c00}`;
function page(url) {
  const layout = Object.keys(LAYOUTS).find((k) => LAYOUTS[k].includes(url));
  const n = ALL.indexOf(url);
  const body = {
    home: `<section class="hero"><h1>Made-up tea shop</h1><p>Leaves from nowhere in particular.</p><button class="flat" type="button">Shop now</button></section>`,
    tea: `<article class="product"><h1>Tea ${n}</h1><div class="grid"><img src="/img/tea-${n}.png" alt="Tea tin ${n}"><img src="/img/leaf.png" alt="" loading="lazy"></div><form><label>How many <input type="number" value="1"></label><button class="flat" type="button">Add</button></form></article>`,
    cup: `<article class="product cup"><h1>Cup ${n}</h1><div class="grid"><img src="/img/cup-${n}.png" alt="Cup ${n}"><img src="/img/gone-${n % 2}.png" alt="Cup from the side"></div><p><a href="/old-cups.html">Older cups</a></p><button class="flat" type="button">Add</button></article>`,
    blog: `<article class="post"><h1>Post ${n}</h1><p>Some words about tea. <a class="plain" href="/tea/green.html">Green tea</a> is nice.</p><img src="/img/post-${n}.png" width="8" height="8"></article>`,
    help: `<section class="help"><h1>Help ${n}</h1><details><summary>Open me</summary><p>Hidden help text with <a href="/help/contact.html">a link</a>.</p></details><form><input type="email" placeholder="Email"><button class="flat" type="submit">Send</button></form></section>`,
  }[layout];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Page ${n} of the made-up tea shop</title><meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style><link rel="stylesheet" href="/shop.css"></head>
<body class="layout-${layout}"><header><a class="plain" href="/">Made-up tea shop</a><button class="ring" type="button">Basket</button>${nav}<div class="drawer"><a href="/help/contact.html">Drawer link</a><button type="button">Close</button></div></header>
<main>${body}</main><footer><p><a href="/help/shipping.html">Shipping</a></p></footer></body></html>`;
}

await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
  if (path === '/shop.css') return res.writeHead(200, { ...cors, 'content-type': 'text/css' }).end(FOCUS_CSS);
  if (ALL.includes(path)) return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : page(path));
  if (path.startsWith('/img/') && !path.includes('gone')) return res.writeHead(200, { ...cors, 'content-type': 'image/png' }).end(req.method === 'HEAD' ? '' : PNG);
  res.writeHead(404, { ...cors, 'content-type': 'text/html' }).end(req.method === 'HEAD' ? '' : '<!doctype html><title>Not found</title>');
});

/** What a report says, without order or times. */
function summary(report) {
  const pages = report.pages.map((p) => p.url + (p.error ? ' ERROR ' + p.error : '')).sort();
  const found = {};
  for (const p of report.pages)
    found[p.url] = p.issues.flatMap((i) => i.nodes.map((n) => `${i.rule} | ${i.kind} | ${i.severity} | ${n.selector} | ${n.html} | ${n.note ?? ''}`)).sort();
  const links = Object.entries(report.linkStatus ?? {}).map(([u, s]) => `${u} ${s.status} ${s.note ?? ''}`).sort();
  const stats = report.pages.map((p) => `${p.url} tab stops ${p.stats.tabStops} sizes ${JSON.stringify(p.stats.sizes ?? null)}`).sort();
  return { pages, found, links, stats };
}
function diff(a, b) {
  const out = [];
  for (const u of new Set([...Object.keys(a.found), ...Object.keys(b.found)])) {
    const x = a.found[u] ?? [], y = b.found[u] ?? [];
    for (const l of x) if (!y.includes(l)) out.push('only one at a time: ' + u + ' | ' + l);
    for (const l of y) if (!x.includes(l)) out.push('only two at a time: ' + u + ' | ' + l);
  }
  return out;
}

const settings = { sitemap: false, pdfs: false, categories: ['accessibility', 'links', 'search', 'standards', 'usability'] };
// Watches the scan screen: how many pages were being checked in the second place, and was any of it shown.
const during = async (page) => {
  let most = 0, shown = false;
  while (!(await page.evaluate(() => location.hash.startsWith('#/report/')).catch(() => true))) {
    const v = await page.evaluate(() => {
      // Once the scan ends the whole stage is put away (display: none): nothing to look at then.
      const spare = document.querySelector('.preview-stage:not(.idle) .preview-spare');
      const frames = spare ? spare.querySelectorAll('.scan-frame:not(.old)').length : 0;
      const look = spare ? getComputedStyle(spare) : null;
      const flat = spare ? [...spare.querySelectorAll('.scan-frame')].filter((f) => getComputedStyle(f).display === 'none' || f.getBoundingClientRect().width === 0).map((f) => f.className + ' ' + f.style.cssText) : [];
      return { frames, shown: !!look && (look.opacity !== '0' || look.pointerEvents !== 'none'), display: flat.length ? flat.join(' / ') : false };
    }).catch(() => ({ frames: 0, shown: false, display: false }));
    most = Math.max(most, v.frames);
    shown ||= v.shown;
    if (v.display) shown = 'no layout: ' + v.display;
    await new Promise((r) => setTimeout(r, 40));
  }
  return { most, shown };
};

try {
  const t1 = Date.now();
  const one = await scan(APP, `http://127.0.0.1:${SITE}/`, { ...settings, speed: 1 }, { timeout: 300000, during });
  const ms1 = Date.now() - t1;
  const t2 = Date.now();
  const two = await scan(APP, `http://127.0.0.1:${SITE}/`, { ...settings, speed: 8 }, { timeout: 300000, during });
  const ms2 = Date.now() - t2;
  console.log(`     (one at a time ${(ms1 / 1000).toFixed(1)} s, two at a time ${(ms2 / 1000).toFixed(1)} s)`);
  const a = summary(one.report), b = summary(two.report);
  want(a.pages.length === ALL.length && !a.pages.some((p) => p.includes('ERROR')), `one at a time: all ${ALL.length} pages were checked`, a.pages);
  want(one.seen.most === 0, 'one at a time: the second place was never used', one.seen);
  want(two.seen.most >= 1, 'two at a time: a second page was checked in the second place', two.seen);
  want(two.seen.shown === false, 'the second place is laid out but never shown', two.seen);
  want(JSON.stringify(a.pages) === JSON.stringify(b.pages), 'the same pages were checked', [a.pages, b.pages]);
  const focus = (s) => Object.values(s.found).flat().filter((l) => /^(a11y-focus-not-visible|kb-)/.test(l)).length;
  want(focus(a) >= ALL.length, 'the focus and keyboard checks found their problems on every page', focus(a));
  const ring = (s) => Object.values(s.found).flat().filter((l) => l.startsWith('a11y-focus-not-visible') && l.includes('ring'));
  want(ring(a).length === 0 && ring(b).length === 0, 'a button whose focus look only real focus shows is never reported, either way', [ring(a), ring(b)]);
  const d = diff(a, b);
  want(d.length === 0, 'the same findings on every page', d.slice(0, 20));
  want(JSON.stringify(a.links) === JSON.stringify(b.links), 'the same answer for every link', [a.links.filter((l) => !b.links.includes(l)), b.links.filter((l) => !a.links.includes(l))]);
  want(a.links.some((l) => l.includes('/old-cups.html 404')) && a.links.some((l) => /gone-\d\.png 404/.test(l)), 'the broken link and the missing pictures are found', a.links.filter((l) => / 404/.test(l)));
  want(JSON.stringify(a.stats) === JSON.stringify(b.stats), 'the same keyboard tab stops and screen sizes on every page', [a.stats.filter((l) => !b.stats.includes(l)), b.stats.filter((l) => !a.stats.includes(l))]);
  want(one.errors.length === 0 && two.errors.length === 0, 'no errors in the app while scanning', [...one.errors, ...two.errors].join(' | '));
} finally {
  await done();
}
