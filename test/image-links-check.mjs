// Link checks of pictures, on a made-up shop:
// - a picture that was seen loading on a page is not checked a second time as a link;
// - a picture no page had loaded when its checks ended (a very slow one) is still checked, after the pages;
// - a picture one page did not load in time, but a later page did, is not checked;
// - one picture file asked for in several sizes (photo.png?width=300, ?width=400) is checked once;
// - a missing picture is still reported, also for its other sizes.
// The page view loads every picture, also the ones marked loading="lazy" in hidden parts, so
// "not loaded" here means slow: the server takes SLOW_MS to send those pictures.
// Self-contained: starts its own servers on ports 8850-8851. Run `npm run build` first.
import { serve, serveApp, scan, want, done } from './lib.mjs';

const APP = 8850, SITE = 8851;
await serveApp(APP);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAEklEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC', 'base64');
const far = 'style="display:none"'; // a lazy picture that is not shown is not loaded when the page opens
const SLOW_MS = 9000; // longer than a page's checks plus the wait for pictures at their end
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const PAGES = {
  '/': page('Made-up lamp shop', `<p><a href="/lamp-1.html">Lamp one</a> <a href="/lamp-2.html">Lamp two</a></p>
<img src="/img/shown.png" alt="A lamp" width="8" height="8">
<img src="/img/sizes.png?width=300" alt="A shade" width="8" height="8" loading="lazy" ${far}>
<img src="/img/later.png?width=300" alt="A switch" width="8" height="8" loading="lazy" ${far}>`),
  '/lamp-1.html': page('Lamp one', `<p><a href="/">Home</a></p>
<img src="/img/shown.png" alt="A lamp" width="8" height="8">
<img src="/img/far.png" alt="A cord" width="8" height="8" loading="lazy" ${far}>
<img src="/img/sizes.png?width=400" alt="A shade" width="8" height="8" loading="lazy" ${far}>
<img src="/img/gone.png?width=300" alt="A bulb" width="8" height="8" loading="lazy" ${far}>`),
  '/lamp-2.html': page('Lamp two', `<p><a href="/">Home</a></p>
<img src="/img/later.png?width=900" alt="A switch" width="8" height="8">
<img src="/img/sizes.png?width=500" alt="A shade" width="8" height="8" loading="lazy" ${far}>
<img src="/img/gone.png?width=400" alt="A bulb" width="8" height="8" loading="lazy" ${far}>`),
};

// "check" = the link checker asked (it asks with HEAD first); "view" = a page loaded the picture.
const asks = {};
const note = (kind, path) => { (asks[path] ??= { check: 0, view: 0 })[kind]++; };
const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
await serve(SITE, (req, res) => {
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  if (PAGES[path]) return res.writeHead(200, { ...cors, 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : PAGES[path]);
  if (path.startsWith('/img/')) {
    note(req.method === 'HEAD' ? 'check' : 'view', path);
    if (path === '/img/gone.png') return res.writeHead(404, { ...cors, 'content-type': 'text/html' }).end('');
    const slow = req.method !== 'HEAD' && (path === '/img/far.png' || path === '/img/sizes.png' || (path === '/img/later.png' && url.searchParams.get('width') === '300'));
    const send = () => { if (!res.destroyed) res.writeHead(200, { ...cors, 'content-type': 'image/png' }).end(req.method === 'HEAD' ? '' : PNG); };
    return slow ? setTimeout(send, SLOW_MS) : send();
  }
  res.writeHead(404, { ...cors, 'content-type': 'text/html' }).end(req.method === 'HEAD' ? '' : '<!doctype html><title>404</title>');
});

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { sitemap: false, keyboard: 'off', phone: false, pdfs: false, categories: ['accessibility', 'links'] });
  if (process.env.SHOW) console.log(JSON.stringify(asks));
  const a = (p) => asks['/img/' + p] ?? { check: 0, view: 0 };
  want(report.pages.length === 3, 'all 3 pages were checked', report.pages.length);
  want(a('shown.png').view >= 1 && a('shown.png').check === 0, 'a picture seen loading on a page is not checked again as a link', a('shown.png'));
  want(a('far.png').view >= 1 && a('far.png').check === 1, 'a picture still loading when the scan looked (a very slow one) is still checked', a('far.png'));
  want(a('later.png').view >= 2 && a('later.png').check === 0, 'a picture the first page did not load in time, but a later page did, is not checked', a('later.png'));
  want(a('sizes.png').check === 1, 'one picture file in three sizes is checked once', a('sizes.png'));
  want(a('gone.png').check === 1, 'the missing picture file is checked once', a('gone.png'));
  const st = report.linkStatus ?? {};
  const gone = Object.keys(st).filter((u) => u.includes('gone.png') && st[u].status === 404);
  want(gone.length === 2, 'the missing picture is reported for both sizes the pages use', Object.entries(st).filter(([u]) => u.includes('gone')));
  const broken = report.pages.flatMap((p) => p.issues.filter((i) => /broken|link/i.test(i.rule)).flatMap((i) => i.nodes.map((n) => p.url + ' ' + (n.html ?? ''))));
  want(broken.some((l) => l.includes('lamp-1') && l.includes('gone.png')) && broken.some((l) => l.includes('lamp-2') && l.includes('gone.png')), 'both pages that show the missing picture are listed', broken);
  want(report.notes.some((n) => /[2-9] pictures were seen loading/.test(n)), 'the report says how many pictures were not checked twice', report.notes);
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await done();
}
