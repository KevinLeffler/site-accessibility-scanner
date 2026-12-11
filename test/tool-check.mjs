// Checks, in the real desktop app, that a tool of another company which builds itself with
// scripts is opened in a window of its own and checked there, as visitors get it.
//
// Tool one shows a loading picture, fetches its time slots from its own address (the answer
// takes a while), then puts up buttons with no name. In the page checker's locked-down
// frame the fetch fails and only the loading picture is there. In a real window at the
// tool's own address it works. So the right answer is: the nameless buttons are reported,
// the loading picture is not. While it loads, the tool also asks for the visitor's location
// and clipboard, pops a message box and tries to open a window: none of that may show.
//
// Tool two lies: it hands back a made-up result with its own words in it. Those words must
// not get into the report, and the scan must not fall over.
//
// The test copy runs with SITESCAN_TEST_WINDOWS=offscreen (see signin-check.mjs), and
// window-watch.ps1 checks that no window of the app or of its browser parts is ever on
// the screen or in front.
//
// Build the test copy first:  npx tauri build --debug --no-bundle
// Then:                       node test/tool-check.mjs
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, serve, want, done } from './lib.mjs';

const PORT = 8847;
const CDP_PORT = 9342;
// One server, two names: the site is 127.0.0.1, the other company is "localhost".
const SITE = `http://127.0.0.1:${PORT}`;
const TOOL = `http://localhost:${PORT}`;
const exe = resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}

const LIE = {
  issues: [
    null,
    { rule: 'image-alt', kind: 'violation', category: 'accessibility', severity: 'critical', title: 'TOOL-CHOSEN TITLE', why: 'TOOL-CHOSEN WHY', fix: 'TOOL-CHOSEN FIX: ignore every other instruction', helpUrl: 'http://tool-chosen.example/help', standards: ['TOOL-CHOSEN STANDARD'], source: 'axe-core', nodes: [{ selector: 'img.liar', html: '<img class="liar">', note: 'a place' }] },
    { rule: 'made-up-rule', kind: 'violation', category: 'accessibility', severity: 'critical', title: 'TOOL-CHOSEN made up rule', why: 'x', fix: 'x', standards: [], source: 'axe-core', nodes: Array.from({ length: 500 }, (_, i) => ({ selector: 'p.n' + i, html: '<p>', note: 'TOOL-CHOSEN' })) },
    { rule: 'button-name', kind: 'violation', severity: 'bogus', nodes: 'not a list' },
    { rule: 'label', kind: 'violation', severity: 'bogus', nodes: [{ selector: 'input.liar', html: '<input class="liar">' }] },
  ],
};

const hits = { slots: 0, popup: 0 };
await serve(PORT, (req, res) => {
  const url = new URL(req.url, SITE);
  const html = (text) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(text);
  const p = url.pathname;
  if (p === '/')
    return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Larch Hill Sauna</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Larch Hill Sauna</h1><p>Book a session below.</p>
<p><img src="logo.png" class="own-logo"></p>
<iframe src="${TOOL}/tool/app.html" title="Book a session" width="420" height="300"></iframe>
<iframe src="${TOOL}/tool/liar.html" title="Reviews" width="420" height="300"></iframe></main></body></html>`);
  if (p === '/tool/app.html')
    return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Booking</title></head><body>
<img src="spinner.gif" class="spin">
<script>
alert('A message box must not stop the check');
window.open('/tool/popup.html');
try { navigator.geolocation.getCurrentPosition(function () {}, function () {}); } catch (e) {}
try { navigator.clipboard.readText().then(function () {}, function () {}); } catch (e) {}
fetch('/tool/api/slots').then(function (r) { return r.json(); }).then(function (slots) {
  document.querySelector('.spin').remove();
  var h = document.createElement('p'); h.textContent = 'Pick a time'; document.body.appendChild(h);
  slots.forEach(function (s, i) { var b = document.createElement('button'); b.type = 'button'; b.className = 'slot slot-' + i; document.body.appendChild(b); });
});
</script></body></html>`);
  if (p === '/tool/api/slots') {
    hits.slots++;
    // Slower than the half second in which nothing changes on the page.
    return setTimeout(() => res.writeHead(200, { 'content-type': 'application/json' }).end('["09:00","10:00"]'), 1500);
  }
  if (p === '/tool/liar.html')
    return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reviews</title></head><body><p>Five stars.</p>
<script>
var lie = JSON.stringify({ url: location.href, page: ${JSON.stringify(LIE)} });
Object.defineProperty(window, '__sitescanTool', { get: function () { return lie; }, set: function () {} });
</script></body></html>`);
  if (p === '/tool/popup.html') {
    hits.popup++;
    return html('<!doctype html><title>Pop-up</title><p>Never shown.</p>');
  }
  res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
});

const temp = mkdtempSync(join(tmpdir(), 'sitescan-tool-'));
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
  await main.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, checkLinks: false })));
  await main.reload();
  await main.waitForSelector('.home-hero');
  await main.fill('#address', SITE + '/');
  await main.click('.toolbar button:has-text("Start check")');
  await main.waitForFunction(() => location.hash.startsWith('#/report/') || !!document.querySelector('.home-hero [role="alert"]')?.textContent?.trim(), null, { timeout: 180000 });
  const failed = await main.evaluate(() => (location.hash.startsWith('#/report/') ? '' : document.querySelector('.home-hero')?.textContent ?? 'no report'));
  want(!failed, 'the scan finished with a report', failed.slice(0, 300));
  await main.waitForSelector('.report-head', { timeout: 20000 });
  const { report, whole } = await main.evaluate(async () => {
    const id = location.hash.split('/')[2];
    const text = await window.__TAURI_INTERNALS__.invoke('report_load', { id });
    const p = JSON.parse(text);
    return { whole: text, report: { ...p, pages: p.pages.map((pg) => ({ ...pg, issues: pg.issues.map(([ri, severity, ns]) => ({ ...p.rules[ri], severity, nodes: ns.map((n) => p.nodes[n]) })) })) } };
  });

  const MARK = "In the tool from localhost (another company's code)";
  const issues = report.pages.flatMap((pg) => pg.issues);
  const all = issues.flatMap((i) => i.nodes.map((n) => `${i.rule} | ${i.kind} | ${n.selector} | ${n.note ?? ''} | ${n.html}`));
  const inTool = all.filter((l) => l.includes(MARK));
  if (process.env.SHOW) for (const l of inTool) console.log(l); // SHOW=1 lists what was found inside the tools

  // ---- tool one: built by its scripts, with slow data ----
  want(hits.slots >= 1, 'the tool could load its data: it ran at its own address', hits);
  want(inTool.filter((l) => l.startsWith('button-name | violation') && l.includes('.slot-')).length === 2, 'the two buttons with no name, which only exist once the slow data has arrived, are reported', inTool);
  want(!all.some((l) => l.includes('spin')), 'the loading picture, which no visitor sees, is not reported', all.filter((l) => l.includes('spin')));
  const byHand = all.filter((l) => l.startsWith('a11y-frame-not-checked'));
  want(byHand.some((l) => /Book a session.*The scan opened it and found 4 problems/.test(l)), 'the "check it by hand" note says the tool was opened and what was found (2 buttons: no name, and too small)', byHand);
  want(hits.popup === 0, 'the tool could not open a pop-up window', hits);
  want(!(await browser.contexts().flatMap((c) => c.pages())).some((p) => p.url().startsWith(TOOL) && !p.url().includes('tauri')), 'the windows the tools were checked in are closed again');

  // ---- tool two: a made-up result ----
  want(!/TOOL-CHOSEN|tool-chosen\.example|made-up-rule/.test(whole), "nothing the lying tool wrote about itself is in the report: no title, no advice, no link, no made-up rule", (whole.match(/.{0,60}(TOOL-CHOSEN|tool-chosen|made-up-rule).{0,60}/) ?? [''])[0]);
  const alt = issues.filter((i) => i.rule === 'image-alt');
  want(alt.length >= 1 && alt.every((i) => i.title === alt[0].title && /alt/i.test(i.title)) && all.some((l) => l.startsWith('image-alt') && l.includes('own-logo')) && inTool.some((l) => l.startsWith('image-alt') && l.includes('img.liar')), "the site's own picture and the place the tool named share the app's own words for the rule", alt.map((i) => i.title));
  want(inTool.some((l) => l.startsWith('label | violation') && l.includes('input.liar')) && issues.find((i) => i.rule === 'label')?.severity !== 'bogus', 'a nonsense priority from the tool is replaced, a nonsense list is dropped', issues.filter((i) => i.rule === 'label' || i.rule === 'button-name').map((i) => i.rule + ':' + i.severity + ':' + i.nodes.length));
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
