// A site that says "too many requests" (HTTP 429) for a page: the page goes to the back
// of the line and is checked later, instead of being dropped or reported as broken.
// Self-contained: starts its own servers on ports 8843-8844. Run `npm run build` first.
import { join } from 'node:path';
import { here, serve, serveApp, staticSite, scan, want, done } from './lib.mjs';

const APP = 8843, SITE = 8844;
await serveApp(APP);
const site = staticSite(join(here, 'sample-site'), SITE);
// about.html answers 429 the first two times it is asked for; a page that never recovers stays 429.
let busy = 0;
await serve(SITE, (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path === '/about.html' && req.method === 'GET' && busy < 2) {
    busy++;
    res.writeHead(429, { 'access-control-allow-origin': '*', 'retry-after': '1', 'content-type': 'text/html' }).end('<!doctype html><title>Too many requests</title>');
    return;
  }
  return site(req, res);
});

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/index.html`, { checkLinks: false });
  const about = report.pages.find((p) => p.url.endsWith('/about.html'));
  want(busy === 2, 'the test site said "too many requests" twice', `said it ${busy} times`);
  want(!!about && !about.error, 'the busy page was checked after it recovered', about ? about.error : 'page missing');
  want(report.linkStatus?.[`http://127.0.0.1:${SITE}/about.html`]?.status === 200, 'the busy page is not reported as broken', JSON.stringify(report.linkStatus?.[`http://127.0.0.1:${SITE}/about.html`]));
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await done();
}
