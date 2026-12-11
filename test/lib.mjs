// Shared helpers for the self-contained checks (crawl-check.mjs and friends).
// Each check starts its own small servers inside its own process, on loopback only,
// drives the built app (dist/) in a headless browser, and reads the saved report.
// Nothing is left running when the check ends. Run `npm run build` first.
import { createServer } from 'node:http';
import { existsSync, statSync, readFileSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const here = dirname(fileURLToPath(import.meta.url));
export const dist = resolve(here, '..', 'dist');

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf' };
const TEXT = new Set(['.html', '.css', '.js', '.xml', '.txt']);
const CORS = { 'access-control-allow-origin': '*' };

const closers = [];

/** Starts a server on loopback only (IPv4 and IPv6), never on the network. */
export async function serve(port, handler) {
  for (const host of ['127.0.0.1', '::1']) {
    await new Promise((done, fail) => {
      const s = createServer(handler);
      s.on('error', (e) => (host === '::1' ? done() : fail(e))); // a PC without IPv6 is fine
      s.listen(port, host, () => { closers.push(() => s.close()); done(); });
    });
  }
}

/**
 * Serves a folder. `__PORT__` in text files becomes the port, so pages can link to
 * their own server by full address. `route(req, res, url)` may answer first (return true).
 * `folderFor(host)` may pick another folder by host name (a sub-site).
 */
export function staticSite(folder, port, { route, folderFor } = {}) {
  return async (req, res) => {
    const url = new URL(req.url, 'http://' + (req.headers.host || 'x'));
    if (route && (await route(req, res, url))) return;
    const root = resolve(folderFor?.(url.hostname) ?? folder);
    const f = normalize(join(root, decodeURIComponent(url.pathname)));
    const hit = [f, join(f, 'index.html')].find((x) => x.startsWith(root) && existsSync(x) && statSync(x).isFile());
    if (!hit) { res.writeHead(404, { ...CORS, 'content-type': 'text/html' }).end('<!doctype html><title>404</title>'); return; }
    const ext = extname(hit);
    const body = TEXT.has(ext) ? readFileSync(hit, 'utf8').replaceAll('__PORT__', String(port)) : readFileSync(hit);
    res.writeHead(200, { ...CORS, 'content-type': MIME[ext] || 'application/octet-stream' }).end(body);
  };
}

/** The built app (dist/). */
export function serveApp(port) {
  return serve(port, staticSite(dist, port));
}

let browser;
let desktop;

/** The same scan in the desktop app (start it with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333). */
async function scanDesktop(address, settings, timeout) {
  desktop ??= await chromium.connectOverCDP(process.env.SITESCAN_CDP);
  const page = desktop.contexts()[0].pages()[0];
  const errors = [];
  const onErr = (e) => errors.push(e.message);
  page.on('pageerror', onErr);
  try {
    await page.evaluate((s) => { localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, ...s })); location.hash = '#/'; }, settings);
    await page.reload();
    await page.waitForSelector('.home-hero', { timeout: 20000 });
    await page.fill('#address', address);
    await page.click('.toolbar button:has-text("Start check")');
    await page.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout });
    await page.waitForSelector('.report-head', { timeout: 20000 });
    const out = await page.evaluate(async () => {
      const id = location.hash.split('/')[2];
      const p = JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id }));
      const pages = p.pages.map((pg) => ({ ...pg, issues: pg.issues.map(([ri, severity, ns]) => ({ ...p.rules[ri], severity, nodes: ns.map((n) => p.nodes[n]) })) }));
      return { report: { ...p, pages }, screen: (document.querySelector('main') ?? document.body).innerText.replace(/\s+/g, ' ') };
    });
    return { ...out, errors };
  } finally {
    page.off('pageerror', onErr);
  }
}

/**
 * Runs one scan in a fresh browser profile and returns the saved report (unpacked)
 * plus what the report screen says. `settings` are merged over the app's defaults.
 */
export async function scan(appPort, address, settings = {}, { timeout = 180000, after, during } = {}) {
  // SITESCAN_CDP=http://127.0.0.1:9333 drives a running test copy of the desktop app instead.
  if (process.env.SITESCAN_CDP) return scanDesktop(address, settings, timeout);
  browser ??= await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // The checks never touch the internet: only this computer's own test servers answer.
  await ctx.route((url) => !/^(127\.0\.0\.1|localhost|\[::1\]|.+\.localhost)$/.test(url.hostname), (r) => r.abort());
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`http://127.0.0.1:${appPort}/`);
    await page.evaluate((s) => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, ...s })), settings);
    await page.reload();
    await page.waitForSelector('.home-hero', { timeout: 20000 });
    await page.fill('#address', address);
    await page.click('.toolbar button:has-text("Start check")');
    // `during(page)` may watch the scan screen while the scan runs (browser runs only); it should end when the report shows.
    const watching = during ? during(page) : null;
    await page.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout });
    await page.waitForSelector('.report-head', { timeout: 20000 });
    const seen = watching ? await watching : undefined;
    const out = await page.evaluate(() => {
      const id = location.hash.split('/')[2];
      const p = JSON.parse(localStorage.getItem('sitescan.report.' + id));
      const pages = p.pages.map((pg) => ({ ...pg, issues: pg.issues.map(([ri, severity, ns]) => ({ ...p.rules[ri], severity, nodes: ns.map((n) => p.nodes[n]) })) }));
      return { report: { ...p, pages }, screen: (document.querySelector('main') ?? document.body).innerText.replace(/\s+/g, ' ') };
    });
    // `after(page)` may look at the report screen while it is still open (browser runs only).
    return { ...out, errors, extra: after ? await after(page) : undefined, seen };
  } finally {
    await ctx.close();
  }
}

/** Every finding of one rule in a report, as "page-url | selector | note" lines. */
export function findings(report, rule) {
  return report.pages.flatMap((pg) => pg.issues.filter((i) => i.rule === rule).flatMap((i) => i.nodes.map((n) => `${pg.url} | ${i.kind} | ${n.selector} | ${n.note ?? ''}`)));
}

let failed = 0;
export function want(ok, what, detail) {
  console.log((ok ? 'OK   ' : 'FAIL ') + what + (!ok && detail !== undefined ? '\n       got: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''));
  if (!ok) failed++;
}

/** Closes the browser and the servers, prints the result, and ends the process. */
export async function done() {
  await browser?.close().catch(() => {});
  for (const c of closers) c();
  console.log(failed ? `${failed} FAILED` : 'ALL OK');
  process.exit(failed ? 1 : 0);
}
