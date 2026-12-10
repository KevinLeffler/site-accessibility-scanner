// "Run the page's own scripts" on a made-up shop whose pages all run the same script:
// - by default the scripts run on a few pages of each layout, not on every page;
// - "every page" runs them on every page;
// - what a script tries to SEND (visitor counter, beacon, cart change) never reaches the site,
//   while what it reads still does, so script-built content is still checked.
// Self-contained: starts its own servers on ports 8846-8847. Run `npm run build` first.
import { serve, serveApp, scan, want, done } from './lib.mjs';

const APP = 8846, SITE = 8847;
const PRODUCTS = 7;
await serveApp(APP);

const SCRIPT = `
fetch('/data.json').then(function (r) { return r.json(); }).then(function (d) {
  var p = document.createElement('p'); p.id = 'built'; p.textContent = d.text; document.body.appendChild(p);
});
navigator.sendBeacon('/beacon', 'hello');
fetch('/cart/update.js', { method: 'POST', body: 'x' });
fetch('/api/collect', { method: 'POST', body: 'x' });
var x = new XMLHttpRequest(); x.open('POST', '/track'); x.send('x');
fetch('/search', { method: 'POST', body: 'q=tent' });
`;
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body class="${title.startsWith('Tent') ? 'product' : 'home'}"><main><h1>${title}</h1>${body}</main><script src="/shop.js"></script></body></html>`;

let hits = {};
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (req.method !== 'OPTIONS' && req.method !== 'HEAD') hits[req.method + ' ' + path] = (hits[req.method + ' ' + path] ?? 0) + 1;
  const send = (type, body) => res.writeHead(200, { ...cors, 'content-type': type, 'cache-control': 'no-store' }).end(body);
  if (path === '/' || path === '/index.html') return send('text/html', page('Made-up tent shop', Array.from({ length: PRODUCTS }, (_, i) => `<p><a href="/tent-${i + 1}.html">Tent ${i + 1}</a></p>`).join('')));
  if (/^\/tent-\d+\.html$/.test(path)) return send('text/html', page('Tent ' + path.match(/\d+/)[0], '<p>A tent that does not exist.</p><p><a href="/">Home</a></p>'));
  if (path === '/shop.js') return send('text/javascript', SCRIPT);
  if (path === '/data.json') return send('application/json', JSON.stringify({ text: 'Built by the script.' }));
  res.writeHead(req.method === 'OPTIONS' ? 204 : 200, cors).end('');
});

const base = { checkLinks: false, sitemap: false, keyboard: 'off', phone: false, pdfs: false };
const sent = () => ['POST /beacon', 'POST /cart/update.js', 'POST /api/collect', 'POST /track'].filter((k) => hits[k]);
try {
  hits = {};
  let { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { ...base, runScripts: true });
  let ran = report.pages.filter((p) => p.stats.scripts).length;
  want(report.pages.length === PRODUCTS + 1, 'every page was checked', `${report.pages.length} pages`);
  want(ran === 4, 'scripts ran on the home page and 3 of the 7 pages with the same layout', `ran on ${ran}`);
  want(hits['GET /data.json'] === 4, 'the script read its data on those 4 pages only', `asked ${hits['GET /data.json']} times`);
  want(sent().length === 0, 'nothing a script tried to send reached the site', sent().join(', '));
  want(hits['POST /search'] === 4, 'a POST that only reads (a search) still works', `sent ${hits['POST /search'] ?? 0} times`);
  want(report.notes.some((n) => /scripts ran on 4 pages/.test(n)), 'the report says where the scripts ran', report.notes.join(' | '));
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));

  hits = {};
  ({ report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { ...base, runScripts: true, scriptsEvery: true }));
  ran = report.pages.filter((p) => p.stats.scripts).length;
  want(ran === PRODUCTS + 1, '"every page" runs the scripts on every page', `ran on ${ran}`);
  want(sent().length === 0, 'and still nothing a script tried to send reached the site', sent().join(', '));

  hits = {};
  ({ report } = await scan(APP, `http://127.0.0.1:${SITE}/`, { ...base, runScripts: false }));
  want(!hits['GET /data.json'] && !hits['GET /shop.js'], 'with scripts off, no script is loaded or run', JSON.stringify(hits));
} finally {
  await done();
}
