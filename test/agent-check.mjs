// Hand-off to an AI coding agent, both ways:
// 1. After a scheduled scan of a site with a folder picked for it, the fix plan and the report
//    are in that folder under their fixed names, and the owner's command was started there.
// 2. Started with --mcp, the app answers an agent on standard input and output: it lists the
//    report, gives a page's problems, and checks one page again. A fixed copy of the page at
//    another address shows the problems as gone; the unchanged page shows them still there.
//    Nothing is saved as a report, the owner's resume point is not touched, no window shows.
// Desktop test: runs the app off the screen. Ports 8881 and 8882, made-up *.localhost names.
import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { here, serve, want, done } from './lib.mjs';

const LIVE = 'http://kite.localhost:8881';
const COPY = 'http://copy.kite.localhost:8882';
// SITESCAN_TEST_EXE: check another copy, for example the release build (it has no console,
// so this proves the agent's pipe works there too).
const exe = process.env.SITESCAN_TEST_EXE || resolve(here, '..', 'src-tauri', 'target', 'debug', 'SiteAccessibilityScanner.exe');
if (!existsSync(exe)) {
  console.log('FAIL no test copy of the app. Run: npx tauri build --debug --no-bundle');
  process.exit(1);
}

// The live site has two plain faults on its start page: no language, and a picture without a text.
const PIC = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const doc = (fixed, title, body) => `<!doctype html><html${fixed ? ' lang="en"' : ''}><head><meta charset="utf-8"><title>${title}</title><meta name="description" content="${title}: a shop that does not exist."><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
const site = (origin, fixed) => (req, res) => {
  const path = new URL(req.url, origin).pathname;
  const html = (t) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(req.method === 'HEAD' ? '' : t);
  if (path === '/robots.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\nAllow: /\n');
  if (path === '/') return html(doc(fixed, 'Made-up kite shop', `<p><img src="${PIC}" width="40" height="40"${fixed ? ' alt="A red kite"' : ''}></p><p><a href="/about.html">About the shop</a></p><p><a href="/kites.html">Our kites</a></p>`));
  if (path === '/about.html') return html(doc(fixed, 'About the kite shop', '<p>We sell kites that do not exist.</p><p><a href="/">Home</a></p>'));
  if (path === '/kites.html') return html(doc(true, 'Our kites', '<p>Red, blue and green.</p><p><a href="/">Home</a></p>'));
  res.writeHead(404, { 'content-type': 'text/html' }).end('<!doctype html><title>404</title>');
};
await serve(8881, site(LIVE, false));
await serve(8882, site(COPY, true));

const temp = mkdtempSync(join(tmpdir(), 'sitescan-agent-'));
const data = join(temp, 'data');
const code = join(temp, 'site code');
mkdirSync(data, { recursive: true });
mkdirSync(code, { recursive: true });
writeFileSync(join(data, 'agent.json'), JSON.stringify({ rules: [{
  site: 'www.kite.localhost:8881', folder: code, manual: false,
  command: `node -e "require('fs').writeFileSync('ran.txt', process.env.SITESCAN_SCORE + '|' + process.env.SITESCAN_SITE + '|' + process.env.SITESCAN_FIX_FILE)"`,
}] }));
const env = { ...process.env, SITESCAN_DATA_DIR: data, WEBVIEW2_USER_DATA_FOLDER: join(temp, 'webview') };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const watch = (pid) => new Promise((res) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'window-watch.ps1'), String(pid), '150'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (e, out) => res(String(out || ''))));
const looks = [];
const read = (name) => { try { return readFileSync(join(code, name), 'utf8'); } catch { return ''; } };

let mcp;
try {
  // ---- 1. a scheduled scan hands its files to the folder and starts the command ----
  const job = spawn(exe, ['--scan', LIVE + '/', '--pages', '0', '--scope', 'site'], { env: { ...env, SITESCAN_TEST_WINDOWS: 'offscreen' }, windowsHide: true, stdio: 'ignore' });
  looks.push(watch(job.pid));
  const ended = await Promise.race([new Promise((r) => job.on('exit', () => r(true))), sleep(240000).then(() => false)]);
  if (!ended) job.kill();
  want(ended, 'the scheduled scan ran and closed the app by itself');
  for (let i = 0; i < 40 && !read('ran.txt'); i++) await sleep(250);
  const plan = read('ACCESSIBILITY-FIXES.md');
  want(/Instructions for the coding agent/.test(plan), 'the fix plan is in the folder picked for the site, under its fixed name', plan.slice(0, 200));
  let saved = null;
  try { saved = JSON.parse(read('accessibility-report.json')); } catch { /* checked below */ }
  want(saved?.format === 'site-scan-report' && saved.pages?.length === 3, 'the report file is there too, with all 3 pages', saved ? saved.pages?.map((p) => p.url) : read('accessibility-report.json').slice(0, 200));
  want(read('accessibility-summary.txt').includes('kite.localhost'), 'and the short summary');
  const ran = read('ran.txt').split('|');
  want(/^\d+$/.test(ran[0] || '') && ran[1] === 'kite.localhost:8881' && (ran[2] || '').endsWith('ACCESSIBILITY-FIXES.md'), 'the command was started in that folder, with the score, the site and the plan file handed to it', read('ran.txt') || readFileSync(join(data, 'app.log'), 'utf8').slice(-600));

  // ---- 2. an agent asks the app (MCP) ----
  mcp = spawn(exe, ['--mcp'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  looks.push(watch(mcp.pid));
  const waiting = new Map();
  const other = [];
  createInterface({ input: mcp.stdout }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { other.push(line); return; }
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let n = 0;
  const ask = (method, params, ms = 240000) => new Promise((res, rej) => {
    const id = ++n;
    waiting.set(id, res);
    setTimeout(() => rej(new Error('no answer to ' + method + ' ' + JSON.stringify(params ?? {}))), ms);
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const tool = async (name, args) => {
    const r = (await ask('tools/call', { name, arguments: args })).result;
    return { text: r?.content?.[0]?.text ?? '', bad: !!r?.isError };
  };

  const hello = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } }, 60000);
  want(hello.result?.serverInfo?.name === 'site-accessibility-scanner' && hello.result?.protocolVersion === '2025-06-18', 'the app says hello to the agent', hello);
  mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  const tools = (await ask('tools/list')).result?.tools ?? [];
  want(['list_reports', 'get_fix_plan', 'list_pages', 'get_page_problems', 'check_page'].every((t) => tools.some((x) => x.name === t && x.inputSchema)), 'it offers its five tools', tools.map((t) => t.name));
  want((await ask('ping')).result !== undefined, 'it answers a ping');
  want((await ask('nonsense/method')).error?.code === -32601, 'an unknown request gets an error, not silence');

  const list = await tool('list_reports', {});
  want(!list.bad && list.text.includes('kite.localhost:8881') && /3 pages/.test(list.text), 'list_reports shows the report of the scheduled scan', list.text);
  const fix = await tool('get_fix_plan', {});
  want(!fix.bad && /Instructions for the coding agent/.test(fix.text), 'get_fix_plan gives the plan', fix.text.slice(0, 200));
  const pages = await tool('list_pages', { site: 'kite.localhost:8881' });
  want(!pages.bad && ['/', '/about.html', '/kites.html'].every((p) => pages.text.includes(LIVE + p)), 'list_pages lists the three pages', pages.text);
  const home = await tool('get_page_problems', { url: LIVE + '/' });
  want(!home.bad && /Rule: image-alt/.test(home.text) && /Rule: html-has-lang/.test(home.text) && /Fix: /.test(home.text), 'get_page_problems gives the two faults of the start page, with how to fix them', home.text.slice(0, 1500));
  const none = await tool('get_page_problems', { url: LIVE + '/nowhere.html' });
  want(none.bad && /not in the report/.test(none.text), 'a page that is not in the report gets a plain "not in the report"', none.text);

  const fixed = await tool('check_page', { url: COPY + '/', compare_to: LIVE + '/' });
  const gone = fixed.text.split('## Gone')[1]?.split('## Still there')[0] ?? '';
  want(!fixed.bad && /image-alt/.test(gone) && /html-has-lang/.test(gone), 'check_page on the fixed copy says both faults are gone', fixed.text.slice(0, 2500));
  const byPath = await tool('check_page', { url: COPY + '/about.html' });
  want(!byPath.bad && byPath.text.includes('Compared with: ' + LIVE + '/about.html') && /html-has-lang/.test(byPath.text.split('## Gone')[1]?.split('## Still there')[0] ?? ''), 'without compare_to, a copy at another address is matched to the same page of the one site', byPath.text.slice(0, 1500));
  const same = await tool('check_page', { url: LIVE + '/' });
  const still = same.text.split('## Still there')[1]?.split('## New')[0] ?? '';
  want(!same.bad && /Result: 0 gone/.test(same.text) && /Rule: image-alt/.test(still) && /Rule: html-has-lang/.test(still), 'check_page on the unchanged page says both are still there', same.text.slice(0, 2500));
  const dead = await tool('check_page', { url: 'http://kite.localhost:8899/' });
  want(/could not be checked/.test(dead.text), 'an address that does not answer is reported as not checked, not as clean', dead.text);

  const index = JSON.parse(readFileSync(join(data, 'reports', 'index.json'), 'utf8'));
  want(index.length === 1, 'the page checks were not saved as reports', index.map((r) => r.target));
  want(!existsSync(join(data, 'unfinished-scan.json')), "the owner's resume point was not touched");
  want(other.length === 0, 'nothing but protocol messages went to the agent', other.slice(0, 5));

  mcp.stdin.end();
  const closed = await Promise.race([new Promise((r) => mcp.on('exit', () => r(true))), sleep(15000).then(() => false)]);
  want(closed, 'the app ends when the agent closes the pipe');
} catch (e) {
  want(false, 'the check ran to the end', String(e?.stack || e));
}

try { mcp?.kill(); } catch { /* already gone */ } // only the copy this check started
const seen = (await Promise.all(looks)).join('\n').trim().split(/\r?\n/).filter((l) => l.startsWith('LOOK '));
want(seen.length > 20 && !seen.some((l) => l.includes('front=True')), `no window of the app or its browser parts was ever in front (${seen.length} looks)`, [...new Set(seen.filter((l) => l.includes('front=True')).map((l) => l.split(' onscreen=')[0]))]);
const shown = [...new Set(seen.map((l) => l.split('onscreen=')[1] || '').filter(Boolean))];
want(shown.length === 0, 'nothing of the app was ever on the screen, also when started for an agent', shown);
await sleep(1500);
try { rmSync(temp, { recursive: true, force: true }); } catch { /* the browser part may still hold a file; it is in the temp folder */ }
await done();
