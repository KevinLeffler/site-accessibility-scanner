// A site with a shop at a second address (shop.example.com), where only the shop asks
// visitors to prove they are a person:
// - the shop's pages are asked for by the app's browser engine too (a window of their own),
//   not by the plain downloader, which such a guard refuses outright;
// - the scan does not stop: the shop's pages are set aside, the other pages are checked, and
//   a box says the shop wants proof of a person;
// - "Open the check" opens the window at the SHOP's address, and after the person passed it
//   every page of both addresses is checked.
// Desktop test: runs the app off the screen. Port 8868, made-up *.localhost names.
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, serve, want, done } from './lib.mjs';

const PORT = 8868;
const CDP_PORT = 9351;
const SITE = `http://tea.localhost:${PORT}`;
const SHOP = `http://shop.tea.localhost:${PORT}`;
const PAGES = 4;
const exe = resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const CHECK = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Just a moment...</title></head><body>
<h1>Verifying your connection</h1><p>Press the button to show you are a person.</p>
<button id="pass" type="button">I am a person</button>
<script>fetch('/check-ran');document.getElementById('pass').onclick=function(){fetch('/pass').then(function(){location.reload();});};</script></body></html>`;
const hits = { pass: 0, checkRan: 0, pages: 0, checks: 0 };
let passedBeforeOpen = -1;
await serve(PORT, (req, res) => {
  const path = new URL(req.url, SITE).pathname;
  const shop = /^shop\./.test(req.headers.host || '');
  const html = (t) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : t);
  if (!shop) {
    if (path === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
    if (path === '/') { hits.pages++; return html(page('Made-up tea shop', '<p><a href="/about.html">About</a></p>' + Array.from({ length: PAGES - 2 }, (_, i) => `<p><a href="${SHOP}/tea-${i + 1}.html">Tea ${i + 1}</a></p>`).join(''))); }
    if (path === '/about.html') { hits.pages++; hits.about = (hits.about ?? 0) + 1; return html(page('About', '<p>Made-up words.</p>')); }
    return res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
  }
  // The shop: everything behind the check, its robots.txt too.
  const ok = /(^|;\s*)passed=1/.test(req.headers.cookie || '');
  if (path === '/pass') { hits.pass++; return res.writeHead(200, { 'set-cookie': 'passed=1; Path=/', 'content-type': 'text/plain' }).end('ok'); }
  if (path === '/check-ran') { hits.checkRan++; return res.writeHead(204).end(); }
  if (!ok) { hits.checks++; (hits.paths ??= []).push(req.method + ' ' + path + ' ' + (req.headers['user-agent'] || '').slice(0, 30)); return res.writeHead(403, { 'cf-mitigated': 'challenge', 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : CHECK); }
  if (path === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
  if (/^\/tea-\d\.html$/.test(path)) { hits.pages++; return html(page('Tea ' + path.match(/\d/)[0], '<p>A tea that does not exist.</p>')); }
  res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

const temp = mkdtempSync(join(tmpdir(), 'sitescan-second-'));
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

  // The scan carries on, and a box says the shop wants proof of a person.
  await main.waitForSelector('.scan-popup button:has-text("Open the check")', { timeout: 60000 });
  await until('the other page of the main address to be checked', () => hits.about >= 1, 60000);
  want(!(await main.locator('.scanbar.paused').count()), 'the scan did not stop for the shop\'s check');
  // (A page or two of the shop may already have been on its way when the check was seen.)
  await sleep(2500);
  const checksAtStop = hits.checks;
  want(checksAtStop <= 5, 'the shop is asked for a few pages at most before it is set aside', hits.paths);
  await sleep(2500);
  want(hits.checks === checksAtStop, 'while the box waits, the scan asks the shop for nothing', { before: checksAtStop, after: hits.checks, paths: hits.paths });
  want(hits.pass === 0 && hits.checkRan === 0, 'the scan never pressed the check, nor ran its page', hits);
  passedBeforeOpen = hits.pass;

  // The person: open the check, pass it in the window, press Done.
  await main.click('.scan-popup button:has-text("Open the check")');
  const check = await until('the check window', async () => {
    for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().startsWith(SHOP) && (await p.title().catch(() => '')).includes('moment')) return p;
    return null;
  });
  await check.click('#pass');
  await until('the page behind the check', async () => /^Tea \d$/.test(await check.title()));
  await main.click('.scan-popup button:has-text("Done")');

  await main.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await main.waitForSelector('.report-head', { timeout: 20000 });
  const report = await main.evaluate(async () => JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id: location.hash.split('/')[2] })));
  const checked = report.pages.filter((p) => !p.error).map((p) => p.url);
  want(checked.length === PAGES, `after the person passed the check, all ${PAGES} pages of both addresses were checked`, report.pages.map((p) => p.url + (p.error ? ' ERROR ' + p.error : '')));
  want(passedBeforeOpen === 0 && hits.pass === 1, 'the check was passed once, by the person', hits);
  const bad = Object.entries(report.linkStatus ?? {}).filter(([, s]) => s.status >= 400);
  want(bad.length === 0, 'no page is reported as broken', bad);
  await sleep(1500);
  want(!(await browser.contexts().flatMap((c) => c.pages())).some((p) => p.url().startsWith(SITE) || p.url().startsWith(SHOP)), 'the hidden windows are gone when the scan ends', (await browser.contexts().flatMap((c) => c.pages())).map((p) => p.url()));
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
