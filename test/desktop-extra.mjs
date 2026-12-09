// Drives the running desktop app (debug port 9333): email via the fake mail server,
// and creating / listing / deleting a Windows scheduled task.
import { chromium } from 'playwright';
const b = await chromium.connectOverCDP('http://127.0.0.1:9333');
const p = b.contexts()[0].pages()[0];
const inv = (cmd, args) => p.evaluate(([c, a]) => window.__TAURI_INTERNALS__.invoke(c, a), [cmd, args]);
const settings = { host: '127.0.0.1', port: 2525, user: 'reports@example.com', pass: 'x', from: 'reports@example.com', to: 'owner@example.com', webhook: '' };
console.log('email:', await inv('email_send', { settings, subject: 'Test', html: '<p>hi</p>', text: 'hi', files: [{ name: 'ACCESSIBILITY-FIXES.md', content: '# test' }] }).then(() => 'sent to fake server', (e) => 'ERR ' + e));
console.log('create:', await inv('schedule_create', { s: { name: 'TEST sample site', freq: 'weekly', day: 'SUN', date: 1, time: '03:30', url: 'http://127.0.0.1:8802/index.html', pages: 10, level: 'AA', scope: 'site', email: false } }).catch((e) => 'ERR ' + e));
console.log('list:', JSON.stringify(await inv('schedule_list').catch((e) => 'ERR ' + e)));
console.log('delete:', await inv('schedule_delete', { name: 'TEST sample site' }).then(() => 'ok', (e) => 'ERR ' + e));
console.log('list after:', JSON.stringify(await inv('schedule_list').catch((e) => 'ERR ' + e)));
await p.evaluate(() => { location.hash = '#/schedule'; });
await p.waitForTimeout(800);
await p.click('summary:has-text("Step by step: set up Gmail")').catch(() => {});
await p.screenshot({ path: 'test/shots-desktop/6-schedule-guides.png', fullPage: false });
await b.close().catch(() => {});
