// Checks how the scan FINDS pages, on test/sample-crawl (a made-up bakery site):
// - a start address that redirects to another address is followed (it used to give
//   "0 pages scanned, 100 / 100");
// - a scan that checked nothing never shows a score;
// - pages only listed in the sitemap, pages linked with another spelling of the site
//   (www), sub-sites, pages shown in a frame and pages built by scripts are all checked.
// Self-contained: starts its own servers on ports 8831-8834. Run `npm run build` first.
import { join } from 'node:path';
import { here, serve, serveApp, staticSite, scan, want, done } from './lib.mjs';

const APP = 8831, SITE = 8832, MOVED = 8833, DOWN = 8834;
const site = join(here, 'sample-crawl');

await serveApp(APP);
await serve(SITE, staticSite(site, SITE, {
  folderFor: (host) => (host.startsWith('shop.') ? join(site, 'sub-shop') : null),
  route: (req, res, url) => {
    const cors = { 'access-control-allow-origin': '*' };
    if (url.hostname.startsWith('shop.')) return false;
    if (url.pathname === '/robots.txt') { res.writeHead(200, { ...cors, 'content-type': 'text/plain' }).end(`User-agent: *\nAllow: /\nSitemap: http://localhost:${SITE}/sitemap-index.xml\n`); return true; }
    if (url.pathname === '/sitemap-index.xml') { res.writeHead(200, { ...cors, 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>http://localhost:${SITE}/sitemap-pages.xml</loc></sitemap></sitemapindex>`); return true; }
    if (url.pathname === '/sitemap-pages.xml') { res.writeHead(200, { ...cors, 'content-type': 'application/xml' }).end(`<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>http://localhost:${SITE}/</loc></url><url><loc>http://localhost:${SITE}/orphan.html</loc></url><url><loc>https://another-site.example/page.html</loc></url></urlset>`); return true; }
    // A page of the site that sends visitors to another website.
    if (url.pathname === '/go-away') { res.writeHead(302, { ...cors, location: `http://127.0.0.1:${DOWN}/elsewhere.html` }).end(); return true; }
    return false;
  },
}));
// The address people type: it sends them on to the real site.
await serve(MOVED, (req, res) => res.writeHead(302, { location: `http://localhost:${SITE}${req.url}`, 'access-control-allow-origin': '*' }).end());
// A site that is down: every address answers with an error. /elsewhere.html stands for "another website".
await serve(DOWN, (req, res) => {
  const ok = req.url.startsWith('/elsewhere');
  res.writeHead(ok ? 200 : 500, { 'access-control-allow-origin': '*', 'content-type': 'text/html' }).end(ok ? '<!doctype html><html lang="en"><title>Another website</title><h1>Another website</h1>' : '<!doctype html><title>Error</title>');
});

const paths = (r) => r.pages.filter((p) => !p.error).map((p) => p.url.replace(/^https?:\/\//, '')).sort();
const has = (r, tail) => paths(r).filter((u) => u === tail).length;
const main = `localhost:${SITE}`;

// ---- 1. The start address redirects; everything else on by default (scripts off).
{
  const { report, screen } = await scan(APP, `http://127.0.0.1:${MOVED}/`);
  const list = paths(report);
  console.log('pages checked:', list.join(', '));
  want(list.length >= 7, 'a start address that redirects is followed, and the site is checked', list);
  want(new URL(report.source.target).host === main, 'the report is named after the site visitors really reach', report.source.target);
  want(report.notes.some((n) => n.includes('sends visitors to')), 'the report says the address sends visitors on', report.notes);
  want(!/0 pages scanned/.test(screen), 'the report does not say 0 pages scanned');
  want(has(report, `${main}/`) === 1, 'the home page is checked once');
  want(has(report, `${main}/orphan.html`) === 1, 'a page only the sitemap lists is checked (sitemap index -> sitemap -> page)');
  want(has(report, `${main}/alias-only.html`) === 1 && !list.some((u) => u.startsWith('www.')), 'a link written with www. is the same site, checked once under the real address', list);
  want(has(report, `shop.localhost:${SITE}/`) === 1, 'a sub-site (shop.) is checked');
  want(has(report, `${main}/frame-inner.html`) === 1, 'a page shown in a frame is checked');
  want(has(report, `${main}/script-only.html`) === 1, 'a page only linked by a script is found');
  const app = report.pages.find((p) => p.url.endsWith('/app.html'));
  want(!!app?.issues.some((i) => i.rule === 'image-alt' && i.nodes.some((n) => n.selector.includes('built-by-script'))), 'content built by scripts is checked (picture with no alt text found)', app?.issues.map((i) => i.rule));
  want(!!app?.issues.some((i) => i.rule === 'ai-js-only-content'), 'the page is still reported as empty without scripts');
  want(!list.some((u) => u.includes('another-site.example') || u.includes(String(DOWN))), 'other websites are not scanned', list);
  want(report.notes.some((n) => /another website/.test(n) && n.includes('/go-away')), 'the report lists the address that leaves the site', report.notes);
}

// ---- 2. Sub-sites and sitemap switched off.
{
  const { report } = await scan(APP, `http://localhost:${SITE}/`, { subdomains: false, sitemap: false });
  const list = paths(report);
  want(!list.some((u) => u.startsWith('shop.')), 'with "Include sub-sites" off, the sub-site is left alone', list);
  want(!has(report, `${main}/orphan.html`), 'with "Read the sitemap" off, the unlinked page is not found', list);
  want(has(report, `${main}/alias-only.html`) === 1, 'www. still counts as the same site', list);
}

// ---- 2b. With a page limit, pages reached by links come before pages only the sitemap lists.
{
  const { report } = await scan(APP, `http://localhost:${SITE}/`, { maxPages: 3 });
  const list = paths(report);
  want(list.length === 3, 'a limit of 3 pages gives 3 pages', list);
  want(has(report, `${main}/`) === 1 && has(report, `${main}/about.html`) === 1, 'the limit is spent on the home page and the pages it links to', list);
  want(!has(report, `${main}/orphan.html`), 'a page only the sitemap lists waits behind the linked pages', list);
}
{
  const { report } = await scan(APP, `http://localhost:${SITE}/orphan.html`, { maxPages: 3 });
  want(has(report, `${main}/`) === 1, 'when links run out before the limit, sitemap pages fill it', paths(report));
}

// ---- 2c. An address that is not a web page says so.
{
  const { screen } = await scan(APP, `http://localhost:${SITE}/robots.txt`);
  want(/did not send a web page \(it sent text\/plain\)/.test(screen) && /No pages could be checked/.test(screen), 'an address that is not a web page gets a reason that fits', screen.slice(0, 300));
}

// ---- 3. A scan that could check nothing must not look clean.
{
  const { report, screen } = await scan(APP, `http://127.0.0.1:${DOWN}/`);
  want(paths(report).length === 0, 'no page was checked on the site that is down');
  want(/No pages could be checked, so there is no score/.test(screen), 'the report says no pages could be checked', screen.slice(0, 300));
  want(/HTTP 500/.test(screen), 'the report says why (HTTP 500)');
  want(!/In good shape|100 \/ 100|No problems found/.test(screen), 'no score and no "In good shape" for a scan that checked nothing', screen.slice(0, 300));
}

await done();
