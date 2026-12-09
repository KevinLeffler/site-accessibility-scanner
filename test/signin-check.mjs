// Checks "Pages behind a login" in the real desktop app.
//
// It starts a small members' site on this computer (loopback only), starts a test copy
// of the desktop app with its own data folder and its own browser profile, signs in
// through the app's sign-in window, and scans. The sign-in name and password are made
// up fresh on every run and exist only in this process.
//
// The test copy runs with SITESCAN_TEST_WINDOWS=offscreen: its windows open far off the
// screen and never come to the front, so the person at the computer is not disturbed.
// (Never start the desktop app from a test without it.)
//
// Build the test copy first:  npx tauri build --debug --no-bundle
// Then:                       node test/signin-check.mjs
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { here, serve, want, done } from './lib.mjs';

const SITE_PORT = 8841;
const CDP_PORT = 9341;
const SITE = `http://127.0.0.1:${SITE_PORT}`;
const exe = resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}

// ---------- the members' site ----------

const USER = 'member-' + randomBytes(4).toString('hex') + '@example.com';
const PASS = randomBytes(12).toString('base64url');
const sessions = new Set();
const hits = { logout: 0, delete: 0, token: 0, cancel: 0, bye: 0 };
/** When set, My account also links a sign-out address that nothing in its name gives away. */
let byeLink = false;
/** Member pages served to a signed-in visitor, by path. */
const served = new Map();
/** When set, the site signs everyone out after this many more member pages. */
let endSessionAfter = -1;
const MANY = 30;

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const memberNav = '<p><a href="/account">My account</a> <a href="/account/orders">My orders</a> <a href="/account/settings">Settings</a> <a href="/account/logout">Log out</a></p>';

function sid(req) {
  const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || '');
  return m && sessions.has(m[1]) ? m[1] : null;
}

await serve(SITE_PORT, (req, res) => {
  const url = new URL(req.url, SITE);
  const html = (code, text, extra = {}) => res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...extra }).end(text);
  const to = (where, extra = {}) => res.writeHead(302, { location: where, ...extra }).end();
  const p = url.pathname;
  if (p === '/') return html(200, page('Kettle Lane Climbing Club', '<p>Welcome to the club.</p><p><a href="/about">About us</a> <a href="/login">Members sign in</a> <a href="/account">My account</a></p>'));
  if (p === '/about') return html(200, page('About the club', '<p>We climb on Tuesdays.</p><p><a href="/">Home</a></p>'));
  if (p === '/login' && req.method === 'GET')
    return html(200, page('Members sign in', '<form method="post" action="/login"><p><label>Email <input name="email" type="email" autocomplete="username"></label></p><p><label>Password <input name="password" type="password" autocomplete="current-password"></label></p><p><label><input name="remember" type="checkbox" value="1"> Keep me signed in</label></p><p><button type="submit">Sign in</button></p></form>'));
  if (p === '/login' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const f = new URLSearchParams(body);
      if (f.get('email') !== USER || f.get('password') !== PASS) return html(401, page('Members sign in', '<p>Wrong email or password.</p><p><a href="/login">Try again</a></p>'));
      const id = randomBytes(16).toString('hex');
      sessions.add(id);
      to('/account', { 'set-cookie': `sid=${id}; Path=/; HttpOnly` + (f.get('remember') ? '; Max-Age=86400' : '') });
    });
    return;
  }
  if (p.startsWith('/account')) {
    if (p === '/account/logout') hits.logout++;
    if (p.startsWith('/account/delete')) hits.delete++;
    if (url.searchParams.has('token')) hits.token++;
    if (p === '/account/m1') hits.cancel++;
    if (p === '/account/bye') hits.bye++;
    const me = sid(req);
    // Like most sites: strangers go to the sign-in page, with a note of where they wanted to go.
    if (!me) return to('/login?next=' + encodeURIComponent(p));
    if (p === '/account/bye') {
      sessions.delete(me);
      return to('/');
    }
    if (p === '/account/logout') {
      sessions.delete(me);
      return to('/');
    }
    served.set(p, (served.get(p) ?? 0) + 1);
    if (endSessionAfter > 0 && --endSessionAfter === 0) sessions.clear();
    if (p === '/account')
      return html(200, page('My account', memberNav + '<p>Member number 5550100.</p><p><img src="/card.png"></p>'
        + '<p><a href="/account/delete/7">Delete address</a> <a href="/account/export?token=abc123">Export my data</a> <a href="/account/m1">Cancel membership</a></p>'
        + (byeLink ? '<p><a href="/account/bye">Leave now</a></p>' : '')
        + (url.searchParams.has('many') || endSessionAfter >= 0 ? '<ul>' + Array.from({ length: MANY }, (_, i) => `<li><a href="/account/p/${i + 1}">Climb log ${i + 1}</a></li>`).join('') + '</ul>' : '')));
    if (p === '/account/orders') return html(200, page('My orders', memberNav + '<p>Order 1001: one chalk bag.</p>'));
    if (p === '/account/settings') return html(200, page('Settings', memberNav + '<p>Email me the newsletter.</p>'));
    if (/^\/account\/p\/\d+$/.test(p)) return html(200, page('Climb log ' + p.split('/').pop(), memberNav + '<p>A good day on the wall.</p>'));
    return html(404, page('Not found', memberNav));
  }
  html(404, page('Not found', '<p><a href="/">Home</a></p>'));
});

// ---------- the app ----------

const temp = mkdtempSync(join(tmpdir(), 'sitescan-signin-'));
const dataDir = join(temp, 'data');
const startApp = () => spawn(exe, [], {
  // Off the screen a browser would slow its pages down to save power: the three switches stop that.
  env: { ...process.env, SITESCAN_TEST_WINDOWS: 'offscreen', SITESCAN_DATA_DIR: dataDir, WEBVIEW2_USER_DATA_FOLDER: join(temp, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT} --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling` },
  windowsHide: true,
  stdio: 'ignore',
});
let app = startApp();
let browser;
// Pictures of the screens, for a person to look at (not kept in git).
const shots = join(here, 'shots-desktop');
mkdirSync(shots, { recursive: true });
async function finish() {
  await browser?.close().catch(() => {});
  app.kill(); // only the copy this check started
  await new Promise((r) => setTimeout(r, 1500));
  try { rmSync(temp, { recursive: true, force: true }); } catch { /* the browser part may still hold a file; it is in the temp folder */ }
  await done();
}

const SAID = '#o-signin ~ [role="alert"] .callout';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, f, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting for ' + what);
    await sleep(250);
  }
}

try {
  const allPages = () => browser.contexts().flatMap((c) => c.pages());
  let main;
  const connect = async () => {
    await until('the app', () => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then((r) => r.ok));
    browser = await until('the app to let the check in', () => chromium.connectOverCDP(`http://127.0.0.1:${CDP_PORT}`));
    main = await until('the main window', async () => allPages().find((p) => /tauri\.localhost/.test(p.url())));
    main.on('dialog', (d) => d.accept());
    await main.waitForSelector('.home-hero', { timeout: 30000 });
  };
  await connect();
  const inv = (cmd, args) => main.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);
  const signInWindow = () => until('the sign-in window', async () => allPages().find((p) => p.url().startsWith(SITE)));

  await main.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 8, maxPages: 0, checkLinks: true })));
  await main.reload();
  await main.waitForSelector('.home-hero');

  /** Opens the sign-in window from Scan options and signs in there. Returns its page. */
  async function openAndSignIn(remember = false) {
    await main.evaluate(() => { location.hash = '#/options'; });
    await main.fill('#signin-site', SITE + '/');
    await main.click('button:has-text("Open the sign-in window")');
    const w = await signInWindow();
    await w.waitForLoadState('domcontentloaded');
    await w.goto(SITE + '/login');
    await w.fill('input[name="email"]', USER);
    await w.fill('input[name="password"]', PASS);
    if (remember) await w.check('input[name="remember"]');
    await w.click('button[type="submit"]');
    await w.waitForURL(SITE + '/account');
    return w;
  }

  async function scanSite(address = SITE + '/') {
    await main.evaluate(() => { location.hash = '#/'; });
    await main.waitForSelector('.home-hero');
    await main.fill('#address', address);
    await main.click('.toolbar button:has-text("Start check")');
  }
  async function report() {
    await main.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 240000 });
    await main.waitForSelector('.report-head', { timeout: 20000 });
    return main.evaluate(async () => {
      const id = location.hash.split('/')[2];
      const p = JSON.parse(await window.__TAURI_INTERNALS__.invoke('report_load', { id }));
      return { ...p, pages: p.pages.map((pg) => ({ ...pg, issues: pg.issues.map(([ri, severity, ns]) => ({ ...p.rules[ri], severity, nodes: ns.map((n) => p.nodes[n]) })) })) };
    });
  }
  const paths = (r) => r.pages.filter((p) => !p.error).map((p) => new URL(p.url).pathname + new URL(p.url).search).sort();

  // 1. Signed out: the members' pages are not reachable.
  await scanSite();
  let r = await report();
  want(!paths(r).includes('/account/orders') && paths(r).includes('/login'), 'signed out: the scan only gets the sign-in page', paths(r));

  // 2. Sign in through the app's window.
  let w = await openAndSignIn();
  const cut = await w.evaluate(async () => {
    const t = window.__TAURI_INTERNALS__;
    if (!t?.invoke) return 'no bridge';
    const tries = {};
    for (const cmd of ['data_folder', 'signin_list', 'report_index', 'plugin:dialog|open']) tries[cmd] = await Promise.race([t.invoke(cmd, {}).then((v) => 'ALLOWED ' + JSON.stringify(v).slice(0, 60), (e) => 'refused: ' + String(e).slice(0, 80)), new Promise((res) => setTimeout(() => res('no answer'), 3000))]);
    return tries;
  });
  want(cut === 'no bridge' || Object.values(cut).every((v) => !String(v).startsWith('ALLOWED')), 'the website in the sign-in window cannot call the app', cut);
  await main.locator('#o-signin').scrollIntoViewIfNeeded();
  await main.screenshot({ path: join(shots, 'signin-1-window-open.png') });
  await main.click('.signin-steps button:has-text("Done")');
  await main.waitForSelector(SAID, { timeout: 30000 });
  await main.screenshot({ path: join(shots, 'signin-2-saved.png') });
  const said = await main.textContent(SAID);
  want(/Saved\. The scan will use this sign-in, and it can tell/.test(said), 'Done: saved, and the app can tell when it ends', said);
  let list = await inv('signin_list');
  want(list.length === 1 && list[0].hosts.includes('127.0.0.1') && list[0].proven === true, 'one saved sign-in, proven', list);
  want(await main.isChecked('#o-signin ~ label.check input'), '"Check pages behind a login" turned itself on');
  await until('the sign-in window to be put away', async () => !allPages().some((p) => p.url().startsWith(SITE)), 10000).then(() => want(true, 'the sign-in window was put away'), () => want(false, 'the sign-in window was put away'));

  // 3. Nothing secret in the app's data folder.
  const secrets = [PASS, ...sessions];
  const leaks = [];
  const walk = (dir) => {
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      const f = join(dir, name);
      if (statSync(f).isDirectory()) walk(f);
      else {
        const text = readFileSync(f, 'latin1');
        if (secrets.some((s) => text.includes(s))) leaks.push(f);
      }
    }
  };
  walk(dataDir);
  want(existsSync(join(dataDir, 'signin.json')) && leaks.length === 0, 'the data folder holds no password and no cookie', leaks);

  // 4. Signed in: the members' pages are checked, and nothing that "does something" is opened.
  Object.keys(hits).forEach((k) => (hits[k] = 0));
  await scanSite();
  r = await report();
  want(['/account', '/account/orders', '/account/settings'].every((p) => paths(r).includes(p)), 'signed in: the members\' pages are in the report', paths(r));
  want(r.pages.some((p) => new URL(p.url).pathname === '/account' && p.issues.some((i) => i.rule === 'image-alt')), 'a problem on a members\' page is found');
  want(Object.values(hits).every((n) => n === 0), 'Log out, Delete, the token link and Cancel were never opened', hits);
  want(sessions.size === 1, 'the scan is still signed in at the end');
  const notes = (r.notes ?? []).join(' | ');
  want(/Checked while signed in to 127\.0\.0\.1:8841/.test(notes), 'the report says it was made signed in', notes);
  want(/4 addresses were not opened/.test(notes), 'the report lists the 4 addresses it left alone', notes);
  walk(dataDir);
  want(leaks.length === 0, 'still no password or cookie in the data folder (reports included)', leaks);

  // 5. The site ends the sign-in before a scan: the scan says so instead of starting.
  sessions.clear();
  await scanSite();
  await main.waitForSelector('text=The sign-in for 127.0.0.1:8841 has ended', { timeout: 30000 }).then(() => want(true, 'ended sign-in: the scan stops and says to sign in again'), () => want(false, 'ended sign-in: the scan stops and says to sign in again'));

  // 6. The site ends the sign-in in the middle of a scan: the scan waits, and carries on after a new sign-in.
  w = await openAndSignIn();
  await main.click('.signin-steps button:has-text("Done")');
  await main.waitForSelector(SAID);
  endSessionAfter = 12;
  served.clear();
  await scanSite();
  await main.waitForSelector('.scanbar-note[role="alert"]', { timeout: 120000 }).then(() => want(true, 'signed out mid-scan: the scan pauses and asks for a new sign-in'), () => want(false, 'signed out mid-scan: the scan pauses and asks for a new sign-in'));
  await main.screenshot({ path: join(shots, 'signin-3-signed-out-mid-scan.png') });
  endSessionAfter = -1;
  w = await openAndSignIn();
  await main.click('.signin-steps button:has-text("Done")');
  await main.waitForSelector(SAID);
  await main.evaluate(() => { location.hash = '#/scan'; });
  await main.click('button:has-text("Resume")');
  r = await report();
  want(/carried on after a new sign-in/.test((r.notes ?? []).join(' | ')), 'after the new sign-in the scan finished and says what happened', r.notes);
  const logs = Array.from({ length: MANY }, (_, i) => '/account/p/' + (i + 1));
  want(logs.every((p) => paths(r).includes(p)), 'every member page is in the report, also the ones asked for while signed out', logs.filter((p) => !paths(r).includes(p)));
  want(Object.values(hits).every((n) => n === 0), 'still nothing that "does something" was opened', hits);

  // 6b. A sign-out link the scan cannot know by its name ("Leave now" -> /account/bye). The scan
  //     must not go round for ever: it finds out which address signs it out, and leaves it alone.
  await openAndSignIn();
  await main.click('.signin-steps button:has-text("Done")');
  await main.waitForSelector(SAID);
  Object.keys(hits).forEach((k) => (hits[k] = 0));
  byeLink = true;
  endSessionAfter = 0; // My account lists the 30 climb logs again
  await scanSite();
  let pauses = 0;
  for (; pauses < 4; pauses++) {
    const paused = await Promise.race([
      main.waitForSelector('.scanbar-note[role="alert"]', { timeout: 120000 }).then(() => true, () => false),
      main.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 }).then(() => false, () => false),
    ]);
    if (!paused) break;
    await openAndSignIn();
    await main.click('.signin-steps button:has-text("Done")');
    await main.waitForSelector(SAID);
    await main.evaluate(() => { location.hash = '#/scan'; });
    await main.click('button:has-text("Resume")');
    await main.waitForSelector('.scanbar-note[role="alert"]', { state: 'detached', timeout: 20000 }).catch(() => {});
  }
  r = await report();
  byeLink = false;
  endSessionAfter = -1;
  want(pauses === 2 && hits.bye === 2, 'an unknown sign-out link: the scan asks for a new sign-in twice, then leaves that link alone', { pauses, bye: hits.bye });
  want((r.notes ?? []).some((n) => n.includes('signed the scan out when it was opened') && n.includes('/account/bye')), 'the report names the address that signs out', r.notes);
  want(logs.every((p) => paths(r).includes(p)), 'and every member page is still in the report', logs.filter((p) => !paths(r).includes(p)));
  want(!paths(r).some((p) => p.startsWith('/login?next=')), 'copies of the sign-in page are not in the report', paths(r).filter((p) => p.startsWith('/login')));

  // 7. Closing the sign-in window with its X means Done.
  await openAndSignIn();
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', `
    Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, System.IntPtr l); public delegate bool EnumProc(System.IntPtr h, System.IntPtr l); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(System.IntPtr h, System.Text.StringBuilder s, int n); [DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);'
    [W.U]::EnumWindows({ param($h, $l) $p = 0; [void][W.U]::GetWindowThreadProcessId($h, [ref]$p); if ($p -eq ${app.pid}) { $s = New-Object System.Text.StringBuilder 300; [void][W.U]::GetWindowText($h, $s, 300); if ($s.ToString().StartsWith('Sign in to')) { [void][W.U]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) } }; $true }, [IntPtr]::Zero) | Out-Null
  `], { windowsHide: true });
  await main.waitForSelector(SAID, { timeout: 30000 }).then(async () => want(/Saved\./.test(await main.textContent(SAID)), 'closing the window with X keeps the sign-in', await main.textContent(SAID)), () => want(false, 'closing the window with X keeps the sign-in'));

  // 8. After the app is closed and started again, a "keep me signed in" sign-in still works.
  //    (A scheduled scan is in the same place: it starts the app by itself.)
  await openAndSignIn(true);
  await main.click('.signin-steps button:has-text("Done")');
  await main.waitForSelector(SAID);
  const gone = new Promise((res) => app.once('exit', res));
  await inv('quit').catch(() => {});
  await Promise.race([gone, sleep(15000)]);
  await browser.close().catch(() => {});
  // The app's browser part takes a moment longer to go: wait until its door is shut.
  await until('the old copy to be gone', () => fetch(`http://127.0.0.1:${CDP_PORT}/json/version`).then(() => false, () => true));
  await sleep(1000);
  app = startApp();
  await connect();
  want((await inv('signin_list')).length === 1, 'after a restart the saved sign-in is still listed');
  Object.keys(hits).forEach((k) => (hits[k] = 0));
  await scanSite();
  r = await report();
  want(['/account', '/account/orders', '/account/settings'].every((p) => paths(r).includes(p)), 'after a restart, a "keep me signed in" sign-in still gets the member pages', paths(r));
  want(Object.values(hits).every((n) => n === 0), 'and nothing that "does something" was opened', hits);

  // 9. Forget: the sign-in is gone, the app's own settings are not.
  await main.evaluate(() => { location.hash = '#/options'; });
  await main.click('button:has-text("Forget saved sign-ins")');
  await until('the list to empty', async () => (await inv('signin_list')).length === 0);
  want(await main.evaluate(() => !!localStorage.getItem('sitescan.settings')), 'Forget leaves the app\'s own settings alone');
  await scanSite();
  r = await report();
  want(!paths(r).includes('/account/orders') && /no sign-in is saved/.test((r.notes ?? []).join(' | ')), 'after Forget the site is scanned signed out, and the report says why', r.notes);
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
}
await finish();
