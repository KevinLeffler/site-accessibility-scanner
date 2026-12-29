// The settings for the hand-off to an AI coding agent (Scheduled scans page):
// a site with a folder that does not exist is refused in plain words; with a real folder it
// is saved and is still there after the app's page loads again; the MCP line names this app.
// The folder box of the system is never opened here (it would be a real box on the screen).
// Desktop test: runs the app off the screen.
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, want, done } from './lib.mjs';

const CDP_PORT = 9357;
const exe = resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}
const temp = mkdtempSync(join(tmpdir(), 'sitescan-agentui-'));
const data = join(temp, 'data');
const code = join(temp, 'site code');
mkdirSync(code, { recursive: true });
const app = spawn(exe, [], {
  env: { ...process.env, SITESCAN_TEST_WINDOWS: 'offscreen', SITESCAN_DATA_DIR: data, WEBVIEW2_USER_DATA_FOLDER: join(temp, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}` },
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
  await main.evaluate(() => { location.hash = '#/schedule'; });
  const box = main.locator('section[aria-labelledby="agent-h"]');
  await box.waitFor({ timeout: 15000 });
  await box.locator('button:has-text("Add a site")').click();
  await box.locator('#ag-site-0').fill('www.example.com');
  await box.locator('#ag-folder-0').fill(join(temp, 'no such folder'));
  await box.locator('button:has-text("Save")').click();
  const bad = await box.locator('.callout.bad').innerText({ timeout: 5000 }).catch(() => '');
  want(/does not exist/.test(bad), 'a folder that does not exist is refused in plain words', bad);
  want(!existsSync(join(data, 'agent.json')), 'and nothing was saved');

  await box.locator('#ag-folder-0').fill(code);
  await box.locator('#ag-cmd-0').fill('node --version');
  want(await box.locator('.callout.warn').count() === 1, 'a command brings up the note about cost and working on a copy');
  await box.locator('button:has-text("Save")').click();
  await box.locator('[role="status"]:has-text("Saved.")').waitFor({ timeout: 5000 });
  const kept = JSON.parse(readFileSync(join(data, 'agent.json'), 'utf8'));
  want(kept.rules?.length === 1 && kept.rules[0].site === 'www.example.com' && kept.rules[0].folder === code && kept.rules[0].command === 'node --version' && kept.rules[0].manual === false, 'the site, folder and command are saved; the command is for scheduled scans only unless ticked', kept);

  await main.reload();
  await box.waitFor({ timeout: 15000 });
  want((await box.locator('#ag-folder-0').inputValue()) === code, 'they are still there when the page loads again');
  await box.locator('summary:has-text("MCP")').click();
  const line = await box.locator('.code-line').innerText();
  want(line.includes('SiteAccessibilityScanner') && line.trim().endsWith('--mcp') && line.startsWith('claude mcp add'), 'the MCP line names this app and ends with --mcp', line);
  if (process.env.SHOT) await box.screenshot({ path: process.env.SHOT });
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
}

await browser?.close().catch(() => {});
app.kill(); // only the copy this check started
const seen = (await watched).trim().split(/\r?\n/).filter((l) => l.startsWith('LOOK '));
want(seen.length > 2 && !seen.some((l) => l.includes('front=True')), `no window of the app was ever in front (${seen.length} looks)`);
const shown = [...new Set(seen.map((l) => l.split('onscreen=')[1] || '').filter(Boolean))];
want(shown.length === 0, 'nothing of the app was ever on the screen', shown);
await sleep(1500);
try { rmSync(temp, { recursive: true, force: true }); } catch { /* the browser part may still hold a file */ }
await done();
