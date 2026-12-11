// The desktop screen on the scan screen never flashes another look of the page.
// While a page is checked it is changed for a moment: menus and pop-ups that are hidden
// until opened are shown, and folded sections are opened. The page used here has a phone
// menu (red) that a wide screen never shows; showing it on the desktop screen, even for one
// frame, made the desktop screen flash a smaller-screen layout on every page.
// - every frame shown on the desktop screen is 1920 wide, inside and out, the whole scan;
// - the screen is filmed: the phone menu is never on it, and the wide look (green) is.
// Self-contained: starts its own servers on ports 8861-8862. Run `npm run build` first.
import { chromium } from 'playwright';
import { serve, serveApp, want, done } from './lib.mjs';

const APP = 8861, SITE = 8862;
await serveApp(APP);
const page = (n) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up kite shop, page ${n}</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 18px sans-serif; color: #111; background: #fff; }
  .wide { background: #0a0; height: 300px; }
  .phone-menu { background: #a00; height: 400px; }
  @media (min-width: 990px) { .phone-menu { display: none; } }
  @media (max-width: 1500px) { .wide { background: #a00; } }
</style></head><body>
<div class="phone-menu"><nav aria-label="Phone menu"><ul><li><a href="/p2">Kites</a><ul><li><a href="/p3">Box kites</a></li></ul></li></ul></nav></div>
<main><h1>Made-up kite shop, page ${n}</h1>
<div class="wide">Kites for every wind.</div>
<details><summary>Sizes</summary><p>Small, medium and large.</p></details>
${[1, 2, 3, 4, 5].map((k) => `<a href="/p${k}">Page ${k}</a>`).join(' ')}
</main></body></html>`;
await serve(SITE, (req, res) => setTimeout(() => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : page(req.url)), 500));

const browser = await chromium.launch();
try {
  const p = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await p.route((url) => !/^(127\.0\.0\.1|localhost)$/.test(url.hostname), (r) => r.abort());
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(`http://127.0.0.1:${APP}/`);
  await p.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 1, maxPages: 5, checkLinks: false, sitemap: false, keyboard: 'all', pdfs: false })));
  await p.reload();
  await p.waitForSelector('.home-hero', { timeout: 20000 });
  // Every animation frame: the frames that can be seen on the desktop screen, and their size.
  await p.evaluate(() => {
    window.__seen = [];
    const tick = () => {
      const scr = document.querySelector('.preview-screen.desktop');
      if (scr && scr.getBoundingClientRect().width > 0) {
        const r = scr.getBoundingClientRect();
        const vis = [...scr.querySelectorAll('iframe')].filter((f) => getComputedStyle(f).opacity !== '0');
        window.__seen.push({ box: [r.left, r.top, r.width, r.height].map(Math.round), widths: vis.map((f) => f.offsetWidth) });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const cdp = await p.context().newCDPSession(p);
  const shots = [];
  cdp.on('Page.screencastFrame', (f) => {
    shots.push(f.data);
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  await p.fill('#address', `http://127.0.0.1:${SITE}/p1`);
  await p.click('.toolbar button:has-text("Start check")');
  // Meanwhile, the width each frame on the desktop screen has inside (what the page lays itself out for).
  const inner = new Set();
  const end = Date.now() + 120000;
  while (Date.now() < end && !(await p.evaluate(() => location.hash.startsWith('#/report/')))) {
    for (const f of p.frames()) {
      if (f === p.mainFrame()) continue;
      try {
        const el = await f.frameElement();
        const seen = await el.evaluate((e) => !!e.closest('.preview-screen.desktop') && getComputedStyle(e).opacity !== '0');
        if (seen) inner.add(await f.evaluate(() => innerWidth));
      } catch {
        /* the frame went away */
      }
    }
  }
  await cdp.send('Page.stopScreencast').catch(() => {});
  const seen = await p.evaluate(() => window.__seen);
  const report = await p.evaluate(() => JSON.parse(localStorage.getItem('sitescan.report.' + location.hash.split('/')[2]) ?? '{}'));
  want((report.pages ?? []).length === 5, 'the scan checked 5 pages', (report.pages ?? []).length);

  const widths = new Set(seen.flatMap((s) => s.widths));
  want(widths.size === 1 && widths.has(1920), 'every frame seen on the desktop screen is 1920 wide, every animation frame of the scan', [...widths]);
  want(inner.size === 1 && inner.has(1920), 'and the page inside it is laid out for 1920 wide', [...inner]);

  // The film: red is the phone menu (and the look under 1500 wide), green the wide look.
  const box = seen.filter((s) => s.widths.length && s.box[2] > 100).at(-1)?.box;
  const look = await browser.newPage();
  let red = 0, green = 0;
  for (const s of box ? shots : []) {
    const c = await look.evaluate(async ({ s, box }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + s;
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = img.width;
      cv.height = img.height;
      const g = cv.getContext('2d');
      g.drawImage(img, 0, 0);
      const d = g.getImageData(box[0], box[1], box[2], box[3]).data;
      let r = 0, gr = 0;
      for (let k = 0; k < d.length; k += 16) {
        if (d[k] > 140 && d[k + 1] < 50 && d[k + 2] < 50) r++;
        if (d[k + 1] > 140 && d[k] < 50 && d[k + 2] < 50) gr++;
      }
      return { r, gr };
    }, { s, box });
    if (c.r > 500) red++;
    if (c.gr > 500) green++;
  }
  want(shots.length > 20 && green > 5, 'the film of the desktop screen shows the page as a wide screen shows it', { shots: shots.length, green });
  want(red === 0, 'the phone menu never shows on the desktop screen, not even for one frame', red + ' frames');
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));
} finally {
  await browser.close();
  await done();
}
