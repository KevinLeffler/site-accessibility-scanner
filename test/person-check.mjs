// Checks, in the real desktop app, a site that asks every visitor to prove they are a person.
//
// The made-up site answers every page (and robots.txt) with a "verifying your connection"
// page until the visitor presses its button, which gives them a pass (a cookie). That is
// what bot protection does. The scan must never press it itself: it stops and waits. Here
// the test plays the person: it presses "Open the check", presses the site's button in the
// window that comes up, and presses Done. Then every page must be checked, at last.
//
// The test copy runs with SITESCAN_TEST_WINDOWS=offscreen, so the check window opens off the
// screen, and window-watch.ps1 checks that no window of the app is ever on the screen or in front.
//
// Build the test copy first:  npx tauri build --debug --no-bundle
// Then:                       node test/person-check.mjs
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, serve, want, done } from './lib.mjs';

const PORT = 8858;
const CDP_PORT = 9349;
const SITE = `http://127.0.0.1:${PORT}`;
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
  const ok = /(^|;\s*)passed=1/.test(req.headers.cookie || '');
  if (path === '/pass') { hits.pass++; return res.writeHead(200, { 'set-cookie': 'passed=1; Path=/', 'content-type': 'text/plain' }).end('ok'); }
  if (path === '/check-ran') { hits.checkRan++; return res.writeHead(204).end(); }
  if (!ok) { hits.checks++; return res.writeHead(403, { 'cf-mitigated': 'challenge', 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : CHECK); }
  const html = (t) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : t);
  if (path === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
  if (path === '/') { hits.pages++; return html(page('Made-up candle shop', Array.from({ length: PAGES - 1 }, (_, i) => `<p><a href="/candle-${i + 1}.html">Candle ${i + 1}</a></p>`).join(''))); }
  if (/^\/candle-\d\.html$/.test(path)) { hits.pages++; return html(page('Candle ' + path.match(/\d/)[0], '<p>A candle that does not exist.</p><p><a href="/">Home</a></p>')); }
  res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

const temp = mkdtempSync(join(tmpdir(), 'sitescan-person-'));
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

  // The scan stops and asks for a person.
  await main.waitForSelector('.scanbar-note button:has-text("Open the check")', { timeout: 60000 });
  const checksAtStop = hits.checks;
  await sleep(2000);
  want(hits.checks === checksAtStop, 'while it waits for a person, the scan asks the site for nothing', { before: checksAtStop, after: hits.checks });
  want(hits.pass === 0 && hits.checkRan === 0, 'the scan never pressed the check, nor ran its page', hits);
  passedBeforeOpen = hits.pass;

  // The person: open the check, pass it in the window, press Done.
  await main.click('.scanbar-note button:has-text("Open the check")');
  const check = await until('the check window', async () => {
    for (const c of browser.contexts()) for (const p of c.pages()) if (p.url().startsWith(SITE) && (await p.title().catch(() => '')).includes('moment')) return p;
    return null;
  });
  await check.click('#pass');
  await until('the page behind the check', async () => (await check.title()) === 'Made-up candle shop');
  await main.click('.scanbar-note button:has-text("Done")');

  await main.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await main.waitForSelector('.report-head', { timeout: 20000 });
  const report = await main.evaluate(async () => JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id: location.hash.split('/')[2] })));
  const checked = report.pages.filter((p) => !p.error).map((p) => p.url);
  want(checked.length === PAGES, `after the person passed the check, all ${PAGES} pages were checked`, report.pages.map((p) => p.url + (p.error ? ' ERROR ' + p.error : '')));
  want(passedBeforeOpen === 0 && hits.pass === 1, 'the check was passed once, by the person', hits);
  const bad = Object.entries(report.linkStatus ?? {}).filter(([, s]) => s.status >= 400);
  want(bad.length === 0, 'no page is reported as broken', bad);
  await sleep(1500);
  want(!(await browser.contexts().flatMap((c) => c.pages())).some((p) => p.url().startsWith(SITE)), 'the check window is gone when the scan ends', (await browser.contexts().flatMap((c) => c.pages())).map((p) => p.url()));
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
