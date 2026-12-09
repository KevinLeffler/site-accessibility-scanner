// Stop button: pressing Cancel in the "Stop now?" box moves focus off Stop,
// so a stray Enter or Space cannot open the box again. Run `npm run build` first.
import { chromium } from 'playwright';
import { serve, serveApp, staticSite, here, want, done } from './lib.mjs';
import { join } from 'node:path';

const APP = 8841, SITE = 8842;
await serveApp(APP);
// A slow site, so the scan is still running while we press keys.
const site = staticSite(join(here, 'sample-site'), SITE);
await serve(SITE, (req, res) => setTimeout(() => site(req, res), 1500));

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route((url) => !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(url.hostname), (r) => r.abort());
  await page.goto(`http://127.0.0.1:${APP}/`);
  await page.evaluate(() => localStorage.setItem('sitescan.settings', JSON.stringify({ speed: 1, maxPages: 0 })));
  await page.reload();
  await page.waitForSelector('.home-hero', { timeout: 20000 });
  await page.fill('#address', `http://127.0.0.1:${SITE}/`);
  await page.click('.toolbar button:has-text("Start check")');
  const stop = page.locator('button:has-text("Stop and see results")');
  await stop.waitFor({ timeout: 20000 });

  let boxes = 0;
  page.on('dialog', (d) => { boxes++; d.dismiss(); });
  await stop.click();
  await page.waitForTimeout(300);
  want(boxes === 1, 'clicking Stop asks first');
  const focused = await page.evaluate(() => document.activeElement?.id);
  want(focused === 'scanbar-title', 'after Cancel, Stop is no longer selected', focused);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Space');
  await page.waitForTimeout(500);
  want(boxes === 1, 'a stray Enter or Space does not open the box again', `boxes: ${boxes}`);
  want(await stop.isVisible(), 'the scan is still running after Cancel');

  // Tab still reaches the buttons from the title.
  await page.keyboard.press('Tab');
  const next = await page.evaluate(() => document.activeElement?.textContent?.trim());
  want(/Pause|Resume|Stop/.test(next ?? ''), 'Tab from the title reaches the scan buttons', next);
} finally {
  await browser.close();
  await done();
}
