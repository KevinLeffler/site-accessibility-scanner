// Takes the README screenshots (docs/screenshots) from the practice site, in the desktop app.
// Start the app with a fresh WEBVIEW2_USER_DATA_FOLDER and SITESCAN_DATA_DIR and
// WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333. Needs the sample site on 8802.
import { chromium } from 'playwright';
const out = 'docs/screenshots';
const b = await chromium.connectOverCDP('http://127.0.0.1:9333');
const p = b.contexts()[0].pages()[0];
await p.setViewportSize({ width: 1440, height: 900 });
await p.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
  localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, maxPages: 0, speed: 2, runScripts: true }));
  localStorage.setItem('sitescan.progressMore', '1');
  location.hash = '#/';
});
await p.reload();
await p.waitForSelector('.home-hero');
// Scan the practice site; catch the scan screen part way, with More details open.
await p.fill('#address', 'http://127.0.0.1:8802/index.html');
await p.click('.toolbar button:has-text("Start check")');
await p.waitForSelector('.scanbar', { timeout: 20000 });
await p.waitForTimeout(2500);
await p.screenshot({ path: out + '/scanning.png' });
await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 600000 });
await p.waitForSelector('.problem');
await p.waitForTimeout(500);
await p.screenshot({ path: out + '/report.png' });

// One problem opened: why, how to fix, where.
await p.locator('.problem-head').first().click();
await p.waitForTimeout(300);
await p.locator('.problem').first().scrollIntoViewIfNeeded();
await p.screenshot({ path: out + '/problem.png' });

// Fix with AI.
await p.click('button:has-text("Fix with AI")');
await p.waitForTimeout(600);
await p.screenshot({ path: out + '/fix-with-ai.png' });
await p.keyboard.press('Escape');

for (const r of ['schedule']) {
  await p.evaluate((h) => { location.hash = '#/' + h; }, r);
  await p.waitForTimeout(700);
  await p.screenshot({ path: `${out}/${r}.png` });
}
await b.close().catch(() => {});
console.log('saved to ' + out);
