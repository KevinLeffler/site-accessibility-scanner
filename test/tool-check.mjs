// Checks, in the real desktop app, that a tool of another company which builds itself with
// scripts is opened in a window of its own and checked there, as visitors get it.
//
// The tool here shows a loading picture, fetches its time slots from its own address, then
// puts up buttons with no name. In the page checker's locked-down frame the fetch fails and
// only the loading picture is there. In a real window at the tool's own address it works.
// So the right answer is: the nameless buttons are reported, the loading picture is not.
//
// The test copy runs with SITESCAN_TEST_WINDOWS=offscreen (see signin-check.mjs), and this
// check also watches that no window of the app is ever on the screen or in front.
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

const hits = { slots: 0, popup: 0 };
await serve(PORT, (req, res) => {
  const url = new URL(req.url, SITE);
  const html = (text) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(text);
  const p = url.pathname;
  if (p === '/')
    return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Larch Hill Sauna</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>Larch Hill Sauna</h1><p>Book a session below.</p>
<iframe src="${TOOL}/tool/app.html" title="Book a session" width="420" height="300"></iframe></main></body></html>`);
  if (p === '/tool/app.html')
    return html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Booking</title></head><body>
<img src="spinner.gif" class="spin">
<script>
alert('A message box must not stop the check');
window.open('/tool/popup.html');
fetch('/tool/api/slots').then(function (r) { return r.json(); }).then(function (slots) {
  document.querySelector('.spin').remove();
  var h = document.createElement('p'); h.textContent = 'Pick a time'; document.body.appendChild(h);
  slots.forEach(function (s, i) { var b = document.createElement('button'); b.type = 'button'; b.className = 'slot slot-' + i; document.body.appendChild(b); });
});
</script></body></html>`);
  if (p === '/tool/api/slots') {
    hits.slots++;
    return res.writeHead(200, { 'content-type': 'application/json' }).end('["09:00","10:00"]');
  }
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

// Every 250 ms for a minute: which program is in front, and where are this app's windows?
const watcher = `
Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p); [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, System.IntPtr l); public delegate bool EnumProc(System.IntPtr h, System.IntPtr l); [DllImport("user32.dll")] public static extern bool IsWindowVisible(System.IntPtr h); [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; } [DllImport("user32.dll")] public static extern bool GetWindowRect(System.IntPtr h, out RECT r);'
$mine = [uint32]$args[0]
for ($i = 0; $i -lt 240; $i++) {
  if (-not (Get-Process -Id $mine -ErrorAction SilentlyContinue)) { break }
  $p = [uint32]0; [void][W.U]::GetWindowThreadProcessId([W.U]::GetForegroundWindow(), [ref]$p)
  $spots = New-Object System.Collections.ArrayList
  [void][W.U]::EnumWindows({ param($h, $l) $q = [uint32]0; [void][W.U]::GetWindowThreadProcessId($h, [ref]$q); if ($q -eq $mine -and [W.U]::IsWindowVisible($h)) { $r = New-Object W.U+RECT; [void][W.U]::GetWindowRect($h, [ref]$r); if (($r.R - $r.L) -gt 100) { [void]$spots.Add("$($r.L),$($r.T)") } }; $true }, [IntPtr]::Zero)
  Write-Output ("front=" + ($p -eq $mine) + " windows=" + ($spots -join ' / '))
  Start-Sleep -Milliseconds 250
}`;
const watched = new Promise((res) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', '& {' + watcher + '} ' + app.pid], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (e, out) => res(String(out || ''))));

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
  await main.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 180000 });
  await main.waitForSelector('.report-head', { timeout: 20000 });
  const report = await main.evaluate(async () => {
    const id = location.hash.split('/')[2];
    const p = JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id }));
    return { ...p, pages: p.pages.map((pg) => ({ ...pg, issues: pg.issues.map(([ri, severity, ns]) => ({ ...p.rules[ri], severity, nodes: ns.map((n) => p.nodes[n]) })) })) };
  });

  const MARK = "In the tool from localhost (another company's code)";
  const all = report.pages.flatMap((pg) => pg.issues.flatMap((i) => i.nodes.map((n) => `${i.rule} | ${i.kind} | ${n.selector} | ${n.note ?? ''} | ${n.html}`)));
  const inTool = all.filter((l) => l.includes(MARK));
  if (process.env.SHOW) for (const l of inTool) console.log(l); // SHOW=1 lists what was found inside the tool
  want(hits.slots >= 1, 'the tool could load its data: it ran at its own address', hits);
  want(inTool.filter((l) => l.startsWith('button-name | violation')).length === 2 && inTool.every((l) => l.includes(' >> ')), 'the two buttons with no name, which only exist once the tool has built itself, are reported', inTool);
  want(!all.some((l) => l.includes('spin')), 'the loading picture, which no visitor sees, is not reported', all.filter((l) => l.includes('spin')));
  const byHand = all.filter((l) => l.startsWith('a11y-frame-not-checked'));
  want(byHand.length === 1 && /The scan opened it and found 4 problems/.test(byHand[0]), 'the "check it by hand" note says the tool was opened and what was found (2 buttons: no name, and too small)', byHand);
  want(hits.popup === 0, 'the tool could not open a pop-up window', hits);
  want(!(await browser.contexts().flatMap((c) => c.pages())).some((p) => p.url().startsWith(TOOL)), 'the window the tool was checked in is closed again');
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
}

await browser?.close().catch(() => {});
app.kill(); // only the copy this check started
const seen = (await watched).trim().split(/\r?\n/).filter((l) => l.startsWith('front='));
want(seen.length > 10 && !seen.some((l) => l.includes('front=True')), `the app was never in front (${seen.length} looks)`, seen.filter((l) => l.includes('front=True')).length);
const places = [...new Set(seen.flatMap((l) => (l.split('windows=')[1] || '').split(' / ').filter(Boolean)))];
want(places.length > 0 && places.every((p) => Number(p.split(',')[0]) <= -20000), 'every window of the app, the tool window too, stayed off the screen', places);
await sleep(1500);
try { rmSync(temp, { recursive: true, force: true }); } catch { /* the browser part may still hold a file; it is in the temp folder */ }
await done();
