// Checks, in the real desktop app, that the pages of the site being scanned are downloaded
// by the app's own browser engine, not by the plain downloader.
//
// The made-up site has a guard like many real ones: it tells a browser from another
// program, and a program gets "too many requests" after its first two pages. A visitor's
// browser never does. So the right answer is: every page is checked, and nothing is
// reported as blocked. The site has no robots.txt: it answers with a "not found" web page
// whose script must never run in the hidden window.
//
// The test copy runs with SITESCAN_TEST_WINDOWS=offscreen, and window-watch.ps1 checks that
// no window of the app or of its browser parts is ever on the screen or in front.
//
// Build the test copy first:  npx tauri build --debug --no-bundle
// Then:                       node test/browser-fetch-check.mjs
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, serve, want, done } from './lib.mjs';

const PORT = 8848;
const CDP_PORT = 9343;
const SITE = `http://127.0.0.1:${PORT}`;
const PAGES = 8;
const exe = resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}

// The home page sets two cookies: the privacy checks must still see them (without their values).
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/site.css"></head><body><main><h1>${title}</h1>${body}<p><a href="/files/price-list.txt">Price list</a></p></main></body></html>`;
// Who asked for what: "program" = the plain downloader (it gives the app's name), "browser" = the browser engine.
const asked = { program: [], browser: [] };
let programPages = 0, ranScript = 0;
await serve(PORT, (req, res) => {
  const path = new URL(req.url, SITE).pathname;
  const who = /SiteAccessibilityScanner/.test(req.headers['user-agent'] || '') ? 'program' : 'browser';
  asked[who].push(req.method + ' ' + path);
  const send = (status, type, body) => res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : body);
  if (path === '/ran-script') { ranScript++; return send(200, 'text/plain', 'x'); }
  const isPage = path === '/' || /^\/kiln-\d+\.html$/.test(path);
  // The guard: another program gets two pages, then "too many requests" for everything.
  if (who === 'program' && (isPage ? ++programPages > 2 : programPages > 2)) return res.writeHead(429, { 'retry-after': '1', 'content-type': 'text/html' }).end('<!doctype html><title>Too many requests</title>');
  if (path === '/') res.setHeader('set-cookie', ['visit_id=abc123; Max-Age=31536000; Path=/', 'basket=1; Path=/; HttpOnly']);
  if (path === '/') return send(200, 'text/html; charset=utf-8', page('Made-up pottery kilns', Array.from({ length: PAGES - 1 }, (_, i) => `<p><a href="/kiln-${i + 1}.html">Kiln ${i + 1}</a></p>`).join('')));
  if (isPage) return send(200, 'text/html; charset=utf-8', page('Kiln ' + path.match(/\d+/)[0], '<p>A kiln that does not exist.</p><p><a href="/">Home</a></p>'));
  if (path === '/site.css') return send(200, 'text/css', 'body { font-family: sans-serif; color: #111; background: #fff; }');
  if (path === '/files/price-list.txt') return send(200, 'text/plain', 'Kiln 1: 100');
  // No robots.txt, no sitemap: a "not found" web page with a script.
  send(404, 'text/html; charset=utf-8', `<!doctype html><html lang="en"><head><title>Not found</title></head><body><h1>Not found</h1><script>fetch('/ran-script');</script></body></html>`);
});

const temp = mkdtempSync(join(tmpdir(), 'sitescan-fetch-'));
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
  await main.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, checkLinks: true, pdfs: false })));
  await main.reload();
  await main.waitForSelector('.home-hero');
  await main.fill('#address', SITE + '/');
  await main.click('.toolbar button:has-text("Start check")');
  await main.waitForFunction(() => location.hash.startsWith('#/report/') || !!document.querySelector('.home-hero [role="alert"]')?.textContent?.trim(), null, { timeout: 180000 });
  const failed = await main.evaluate(() => (location.hash.startsWith('#/report/') ? '' : document.querySelector('.home-hero')?.textContent ?? 'no report'));
  want(!failed, 'the scan finished with a report', failed.slice(0, 300));
  await main.waitForSelector('.report-head', { timeout: 20000 });
  const report = await main.evaluate(async () => JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id: location.hash.split('/')[2] })));

  const checked = report.pages.filter((p) => !p.error);
  want(checked.length === PAGES, `all ${PAGES} pages were checked, though the guard lets another program have only 2`, report.pages.map((p) => p.url + (p.error ? ' ERROR ' + p.error : '')));
  const bad = Object.entries(report.linkStatus ?? {}).filter(([, s]) => s.status !== 200 && s.status !== 404);
  want(bad.length === 0, 'no address of the site is reported as blocked or broken', bad);
  const pagesByBrowser = asked.browser.filter((l) => /^GET \/kiln-\d+\.html$/.test(l)).length;
  want(pagesByBrowser === PAGES - 1, 'the pages were asked for by the browser engine', { browser: pagesByBrowser, program: asked.program });
  want(asked.browser.includes('GET /site.css'), 'the style sheet was asked for by the browser engine', asked.browser.filter((l) => l.includes('css')));
  want(asked.browser.some((l) => l.endsWith(' /files/price-list.txt')), 'the link check of a file of the site went through the browser engine', [...asked.browser, ...asked.program].filter((l) => l.includes('price')));
  want(asked.program.join() === 'GET /', 'the plain downloader asked for one thing only: the first page once more, to read the cookies its answer sets', asked.program);
  want(asked.browser.includes('GET /'), 'the first page was asked for by the browser engine too', asked.browser.slice(0, 5));
  const whole = JSON.stringify(report);
  want(/visit_id/.test(whole) && !/abc123/.test(whole), 'a cookie the site set is still seen by the privacy checks, without its value', (whole.match(/.{0,80}visit_id.{0,80}/) ?? ['visit_id not in the report'])[0]);
  want(ranScript === 0, 'the "not found" page the hidden window got for robots.txt never ran its script', ranScript);
  await sleep(1500);
  want(!(await browser.contexts().flatMap((c) => c.pages())).some((p) => p.url().startsWith(SITE)), 'the hidden window is closed when the scan ends', (await browser.contexts().flatMap((c) => c.pages())).map((p) => p.url()));
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
}

await browser?.close().catch(() => {});
// A fast scan can be over before the watcher has had a good look: give it a few more seconds.
await sleep(4000);
app.kill(); // only the copy this check started
const seen = (await watched).trim().split(/\r?\n/).filter((l) => l.startsWith('LOOK '));
want(seen.length > 20 && !seen.some((l) => l.includes('front=True')), `no window of the app or its browser parts was ever in front (${seen.length} looks)`, [...new Set(seen.filter((l) => l.includes('front=True')).map((l) => l.split(' onscreen=')[0]))]);
const shown = [...new Set(seen.map((l) => l.split('onscreen=')[1] || '').filter(Boolean))];
want(shown.length === 0, 'nothing of the app was ever on the screen: no window, no question box of the browser', shown);
await sleep(1500);
try { rmSync(temp, { recursive: true, force: true }); } catch { /* the browser part may still hold a file; it is in the temp folder */ }
await done();
