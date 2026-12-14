// A site whose bare address sends visitors on to "www" (tea.localhost -> www.tea.localhost),
// behind a guard that refuses every program that is not a browser:
// - the first page is asked for by the app's browser engine at the address the site moved to,
//   not by the plain downloader (which the guard refuses: the scan would end with 0 pages);
// - the scan carries on at www, and every page is checked.
// Desktop test: runs the app off the screen. Port 8876, made-up *.localhost names.
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, serve, want, done } from './lib.mjs';

const PORT = 8876;
const CDP_PORT = 9353;
const SITE = `http://tea.localhost:${PORT}`;
const WWW = `http://www.tea.localhost:${PORT}`;
const PAGES = 4;
const exe = resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const hits = { pages: 0, refused: [] };
await serve(PORT, (req, res) => {
  const path = new URL(req.url, SITE).pathname;
  // The guard: only a browser sends these headers.
  if (!req.headers['sec-fetch-mode']) { hits.refused.push(req.method + ' ' + (req.headers.host || '') + path); return res.writeHead(403, { 'content-type': 'text/html' }).end('<!doctype html><title>Access denied</title>'); }
  if (!/^www\./.test(req.headers.host || '')) return res.writeHead(301, { location: WWW + req.url }).end();
  const html = (t) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : t);
  if (path === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
  if (path === '/') { hits.pages++; return html(page('Made-up tea shop', Array.from({ length: PAGES - 1 }, (_, i) => `<p><a href="/tea-${i + 1}.html">Tea ${i + 1}</a></p>`).join(''))); }
  if (/^\/tea-\d\.html$/.test(path)) { hits.pages++; return html(page('Tea ' + path.match(/\d/)[0], '<p>A tea that does not exist.</p>')); }
  res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

const temp = mkdtempSync(join(tmpdir(), 'sitescan-moved-'));
const app = spawn(exe, [], {
  env: { ...process.env, SITESCAN_TEST_WINDOWS: 'offscreen', SITESCAN_DATA_DIR: join(temp, 'data'), WEBVIEW2_USER_DATA_FOLDER: join(temp, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}` },
  windowsHide: true,
  stdio: 'ignore',
});
const watched = new Promise((res) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'window-watch.ps1'), String(app.pid), '150'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out) => res(String(out || ''))));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, f, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await Promise.resolve().then(f).catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(250);
  }
}

let browser;
try {
  await until('the app', () => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.ok));
  browser = await until('the app to let the check in', () => chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`));
  const main = await until('the main window', async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost/.test(p.url())));
  await main.waitForSelector('.home-hero', { timeout: 30000 });
  await main.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, checkLinks: false, sitemap: false, pdfs: false })));
  await main.reload();
  await main.waitForSelector('.home-hero');
  await main.fill('#address', SITE + '/');
  await main.click('.toolbar button:has-text("Start check")');

  await main.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await main.waitForSelector('.report-head', { timeout: 20000 });
  const report = await main.evaluate(async () => JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id: location.hash.split('/')[2] })));
  const checked = report.pages.filter((p) => !p.error).map((p) => p.url);
  want(checked.length === PAGES && checked.every((u) => u.startsWith(WWW)), `all ${PAGES} pages were checked, at the address the site moved to`, report.pages.map((p) => p.url + (p.error ? ' ERROR ' + p.error : '')));
  want(!hits.refused.some((x) => / \S*\/(tea-\d\.html)?$/.test(x)), 'no page was asked for by the plain downloader', hits.refused);
  await sleep(1500);
  want(!(await browser.contexts().flatMap((c) => c.pages())).some((p) => p.url().startsWith(SITE) || p.url().startsWith(WWW)), 'the hidden windows are gone when the scan ends', (await browser.contexts().flatMap((c) => c.pages())).map((p) => p.url()));
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
}

await browser?.close().catch(() => {});
app.kill(); // only the copy this check started
const seen = (await watched).trim().split(/\r?\n/).filter((l) => l.startsWith('LOOK '));
want(seen.length > 20 && !seen.some((l) => l.includes('front=True')), `no window of the app or its browser parts was ever in front (${seen.length} looks)`, [...new Set(seen.filter((l) => l.includes('front=True')).map((l) => l.split(' onscreen=')[0]))]);
const shown = [...new Set(seen.map((l) => l.split('onscreen=')[1] || '').filter(Boolean))];
want(shown.length === 0, 'nothing of the app was ever on the screen: no window, no question box of the browser', shown);
await sleep(1500);
try { rmSync(temp, { recursive: true, force: true }); } catch { /* the browser part may still hold a file; it is in the temp folder */ }
await done();
