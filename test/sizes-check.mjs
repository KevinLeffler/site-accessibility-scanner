// Checks at other screen sizes, on a made-up page whose layout changes with the width:
// a wide screen (1920), a small laptop (1280), a tablet (768) and a phone (320).
// - a button with no name that only a tablet shows is found, and the finding says where;
// - the same for one that only a small laptop shows;
// - a box that sticks out past the edge on a tablet is reported for the tablet;
// - what a wide screen shows too is reported once, not once per size;
// - the wide screen and the phone each get a frame of their own on the scan screen.
// Self-contained: starts its own servers on ports 8854-8855. Run `npm run build` first.
import { chromium } from 'playwright';
import { serve, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8854, SITE = 8855;
await serveApp(APP);
const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Made-up clock shop</title><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { margin: 0; font: 18px/1.5 sans-serif; color: #111; background: #fff; }
  main { padding: 16px; }
  .only-tablet, .only-laptop, .tablet-wide { display: none; }
  @media (min-width: 700px) and (max-width: 900px) { .only-tablet { display: block; } .tablet-wide { display: block; width: 1000px; height: 40px; background: #ddd; } }
  @media (min-width: 1200px) and (max-width: 1350px) { .only-laptop { display: block; } }
  button { min-width: 48px; min-height: 48px; }
</style></head><body><main>
<h1>Made-up clock shop</h1>
<p>Clocks that do not exist, at fair prices.</p>
<button type="button" class="always"></button>
<div class="only-tablet"><button type="button" class="tablet-menu"></button></div>
<div class="only-laptop"><button type="button" class="laptop-menu"></button></div>
<div class="tablet-wide">A box that is too wide for a tablet</div>
</main></body></html>`;
let slow = 0;
await serve(SITE, (req, res) => setTimeout(() => res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? '' : PAGE), slow));

try {
  const { report, errors } = await scan(APP, `http://127.0.0.1:${SITE}/`, { checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false });
  const names = findings(report, 'button-name');
  const line = (cls) => names.filter((l) => l.includes(cls));
  want(line('tablet-menu').length === 1 && /tablet screen \(768px wide\)/.test(line('tablet-menu')[0]), 'a nameless button only a tablet shows is found, and the finding says so', line('tablet-menu'));
  want(line('laptop-menu').length === 1 && /small laptop screen \(1280px wide\)/.test(line('laptop-menu')[0]), 'a nameless button only a small laptop shows is found, and the finding says so', line('laptop-menu'));
  want(line('always').length === 1 && !/px wide/.test(line('always')[0]), 'a nameless button every screen shows is reported once, for the wide screen', line('always'));
  const side = findings(report, 'compat-sideways-scroll');
  want(side.length === 1 && side[0].includes('tablet-wide') && /tablet screen \(768px wide\)/.test(side[0]), 'a box that sticks out on a tablet is reported for the tablet', side);
  want(findings(report, 'a11y-reflow').length === 0, 'nothing sticks out on the phone, so nothing is reported for the phone', findings(report, 'a11y-reflow'));
  want(errors.length === 0, 'no errors in the app while scanning', errors.join(' | '));

  // The scan screen: two frames side by side, each at its own size, and the wide one is never resized.
  slow = 1500;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    await page.goto(`http://127.0.0.1:${APP}/`);
    await page.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 1, maxPages: 0, checkLinks: false, sitemap: false, keyboard: 'off', pdfs: false })));
    await page.reload();
    await page.waitForSelector('.home-hero', { timeout: 20000 });
    await page.fill('#address', `http://127.0.0.1:${SITE}/`);
    await page.click('.toolbar button:has-text("Start check")');
    await page.waitForSelector('.preview-screen.desktop .scan-frame', { timeout: 20000 });
    const widths = new Set();
    const end = Date.now() + 15000;
    let shown = null;
    while (Date.now() < end && !(await page.evaluate(() => location.hash.startsWith('#/report/')))) {
      const now = await page.evaluate(() => {
        // Once the scan ends the stage is put away (display: none) a moment before the report opens: not a size change.
        const box = (sel) => { const f = document.querySelector('.preview-stage:not(.idle) ' + sel); return f ? { w: f.offsetWidth, h: f.offsetHeight, seen: getComputedStyle(f).opacity !== '0' } : null; };
        return { desktop: box('.preview-screen.desktop .scan-frame'), phone: box('.preview-screen.phone .scan-frame:not(.loading)'), a: document.querySelector('.preview-screen.desktop')?.getBoundingClientRect().right, b: document.querySelector('.preview-screen.phone')?.getBoundingClientRect().left };
      }).catch(() => null);
      if (now?.desktop) widths.add(now.desktop.w);
      if (now?.desktop && now?.phone) shown = now;
      await page.waitForTimeout(40);
    }
    want([...widths].join() === '1920', 'the wide screen is drawn 1920 wide and never changes size during the checks', [...widths]);
    want(shown?.desktop.h === 1080 && shown?.phone.w === 320, 'the monitor is 1920 x 1080, and the phone next to it is 320 wide whenever it is shown', shown);
    want(shown && shown.b > shown.a, 'the phone sits to the right of the monitor', shown);
  } finally {
    await browser.close();
  }
} finally {
  await done();
}
