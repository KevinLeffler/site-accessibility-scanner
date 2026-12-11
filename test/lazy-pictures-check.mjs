// Pictures marked loading="lazy" in a made-up shop:
// - lazy pictures inside a hidden menu are loaded by the page view, so they are NOT link-checked;
// - a missing lazy picture IS link-checked, and reported broken with its real answer (404);
// - the page's own loading="lazy" is what the checks see: the "many images load before they
//   are needed" finding, and every other finding, are the same with the picture loading on and off.
// Self-contained: starts its own servers on ports 8900-8901. Run `npm run build` first.
import { serve, serveApp, scan, want, done } from './lib.mjs';

const APP = 8900, SITE = 8901;
await serveApp(APP);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');
const eager = Array.from({ length: 12 }, (_, i) => `<img src="/img/tea-${i}.png" alt="Tea tin ${i}" width="8" height="8">`).join('\n');
const HOME = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up tea shop</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
<header><button type="button" aria-expanded="false">Menu</button>
<nav aria-label="Shop" style="display:none"><ul>
<li><a href="/green.html"><img src="/img/menu-green.png" alt="" width="8" height="8" loading="lazy"> Green tea</a></li>
<li><a href="/black.html"><img src="/img/menu-black.png" alt="" width="8" height="8" loading="lazy"> Black tea</a></li>
<li><a href="/herbal.html"><img src="/img/menu-herbal.png" alt="" width="8" height="8" loading="LAZY"> Herbal tea</a></li>
</ul></nav></header>
<main><h1>Made-up tea shop</h1>
<div class="slider"><div class="slide" style="display:none"><img src="/img/missing-slide.png" alt="A teapot" width="8" height="8" loading="lazy"></div></div>
<p><img src="/img/no-words.png" width="8" height="8" loading="lazy"></p>
${eager}
</main></body></html>`;

const asks = {};
const note = (kind, path) => { (asks[path] ??= { check: 0, view: 0 })[kind]++; };
const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/') return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : HOME);
  if (path.startsWith('/img/')) {
    note(req.method === 'HEAD' ? 'check' : 'view', path);
    if (path === '/img/missing-slide.png') return res.writeHead(404, { ...cors, 'content-type': 'text/html' }).end('');
    return res.writeHead(200, { ...cors, 'content-type': 'image/png' }).end(req.method === 'HEAD' ? '' : PNG);
  }
  res.writeHead(200, { ...cors, 'content-type': 'text/html' }).end(req.method === 'HEAD' ? '' : '<!doctype html><title>Tea</title>');
});

const settings = { maxPages: 1, sitemap: false, keyboard: 'off', phone: false, pdfs: false, categories: ['accessibility', 'links', 'usability'] };
const lines = (report, keep) => report.pages.flatMap((pg) => pg.issues.filter(keep).flatMap((i) => i.nodes.map((n) => `${i.rule} | ${i.kind} | ${n.selector} | ${n.html} | ${n.note ?? ''}`))).sort();

try {
  const on = await scan(APP, `http://127.0.0.1:${SITE}/`, settings);
  const seen = JSON.parse(JSON.stringify(asks));
  for (const k of Object.keys(asks)) delete asks[k];
  const off = await scan(APP, `http://127.0.0.1:${SITE}/`, { ...settings, checkLinks: false });
  if (process.env.SHOW) console.log(JSON.stringify(seen), JSON.stringify(asks));
  const a = (p) => seen['/img/' + p] ?? { check: 0, view: 0 };
  want(on.report.pages.length === 1 && !on.report.pages[0].error, 'the page was checked', on.report.pages.map((p) => p.error));
  for (const p of ['menu-green.png', 'menu-black.png', 'menu-herbal.png'])
    want(a(p).view >= 1 && a(p).check === 0, `a lazy picture in the hidden menu is seen loading, not link-checked (${p})`, a(p));
  want(a('missing-slide.png').check === 1, 'the missing lazy picture is link-checked', a('missing-slide.png'));
  const st = on.report.linkStatus ?? {};
  const missing = Object.entries(st).filter(([u]) => u.includes('missing-slide.png'));
  want(missing.length === 1 && missing[0][1].status === 404, 'the missing lazy picture is reported with its real answer (404)', missing);
  const broken = on.report.pages.flatMap((p) => p.issues.filter((i) => /broken|link/i.test(i.rule)).flatMap((i) => i.nodes.map((n) => n.html ?? '')));
  want(broken.some((h) => h.includes('missing-slide.png')), 'the page lists the missing picture as broken', broken);
  const notLazy = (r) => lines(r, (i) => i.rule === 'perf-images-not-lazy');
  want(notLazy(on.report).length > 0 && notLazy(on.report).every((l) => / 1[23] images load straight away/.test(l)), 'the "images load before they are needed" finding does not count the pictures marked lazy', notLazy(on.report));
  want(JSON.stringify(notLazy(on.report)) === JSON.stringify(notLazy(off.report)), 'that finding is the same with the pictures loaded and without', [notLazy(on.report), notLazy(off.report)]);
  const others = (r) => lines(r, (i) => i.category !== 'links');
  want(JSON.stringify(others(on.report)) === JSON.stringify(others(off.report)), 'every other finding is the same too', [others(on.report).filter((l) => !others(off.report).includes(l)), others(off.report).filter((l) => !others(on.report).includes(l))]);
  const noWords = others(on.report).filter((l) => l.includes('no-words.png'));
  want(noWords.length > 0 && noWords.every((l) => l.includes('loading="lazy"') && !l.includes('eager')), 'a finding on a lazy picture shows the page\'s own loading="lazy"', noWords);
  want(on.errors.length === 0 && off.errors.length === 0, 'no errors in the app while scanning', [...on.errors, ...off.errors].join(' | '));
} finally {
  await done();
}
