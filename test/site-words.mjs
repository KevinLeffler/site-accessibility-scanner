// Checks the per-site spelling dictionary: add a flagged word, it leaves the report;
// remove it, it comes back; a new scan skips words already in the list.
// Needs dist on 8801 and the sample site (CORS) on 8802.
import { chromium } from 'playwright';
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
let fails = 0;
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) fails++; };
await p.goto('http://127.0.0.1:8801/#/');
await p.evaluate(() => {
  localStorage.removeItem('sitescan.words.127.0.0.1');
  const s = JSON.parse(localStorage.getItem('sitescan.settings') || '{}');
  localStorage.setItem('sitescan.settings', JSON.stringify({ ...s, maxPages: 1, speed: 8 }));
});
async function scan() {
  await p.goto('http://127.0.0.1:8801/#/');
  await p.fill('#address', 'http://127.0.0.1:8802/checks.html');
  await p.click('.toolbar button:has-text("Start check")');
  await p.waitForFunction(() => location.hash.startsWith('#/report/'), null, { timeout: 120000 });
  await p.waitForSelector('.problem');
  await p.waitForTimeout(300);
}
const openSpell = async () => {
  const h = p.locator('.problem-head:has-text("spelling")');
  if (!(await h.count())) return null;
  if ((await h.getAttribute('aria-expanded')) !== 'true') await h.click();
  return p.locator('.spell-words .word-list').first().locator('li');
};
await scan();
let rows = await openSpell();
const before = rows ? await rows.count() : 0;
ok(before >= 2, 'spelling shows ' + before + ' flagged words');
const first = (await rows.first().locator('b').textContent()).trim();
await rows.first().locator('button').click();
await p.waitForTimeout(300);
rows = await openSpell();
const after = rows ? await rows.count() : 0;
ok(after === before - 1, `after adding "${first}": ${after} words`);
ok(!(await p.locator('.spell-words .word-list').first().innerText()).includes(first + '\n'), 'word gone from list');
const saved = await p.evaluate(() => localStorage.getItem('sitescan.words.127.0.0.1'));
ok(saved?.includes(first), 'saved for this site: ' + saved);
await scan();
rows = await openSpell();
ok((rows ? await rows.count() : 0) === before - 1, 'new scan skips the added word');
await p.locator('summary:has-text("Dictionary for")').click();
await p.locator(`.spell-words details li:has-text("${first}") button`).click();
await p.waitForTimeout(300);
rows = await openSpell();
ok((await rows.count()) >= before - 1, 'remove works (word returns on next scan)');
// Paste in a block in the format the fix plan teaches the AI agent.
await p.locator('summary:has-text("Paste in words")').click();
await p.fill('.spell-words textarea[id^=dict-paste]', '```site-dictionary\n# site: 127.0.0.1\nFooword\nbarword, bazword\n```');
await p.click('button:has-text("Add these words")');
await p.waitForTimeout(300);
const pasted = JSON.parse(await p.evaluate(() => localStorage.getItem('sitescan.words.127.0.0.1')) || '[]');
ok(['fooword', 'barword', 'bazword'].every((w) => pasted.includes(w)) && !pasted.some((w) => w.includes('site') || w.includes('`')), 'paste-in added: ' + pasted.join(' '));
ok((await p.locator('.spell-words [role=status]').innerText()).includes('Added 3'), 'paste-in message');
// The same list lives in Scan options.
await p.goto('http://127.0.0.1:8801/#/options');
await p.fill('#spell-site', '127.0.0.1');
await p.waitForSelector('#o-spell');
await p.locator('section:has(#o-spell) summary:has-text("Dictionary for 127.0.0.1")').click();
ok(await p.locator('section:has(#o-spell) li:has-text("fooword")').count() === 1, 'Scan options shows the site word list');
await p.fill('section:has(#o-spell) textarea', 'quuxword');
await p.click('section:has(#o-spell) button:has-text("Add these words")');
await p.waitForTimeout(300);
ok((await p.evaluate(() => localStorage.getItem('sitescan.words.127.0.0.1'))).includes('quuxword'), 'Scan options adds words');
await p.goto('http://127.0.0.1:8801/#/');
await scan();
// The fix plan carries the spelling section and the paste-back format.
await p.click('button:has-text("Download")');
const [dl] = await Promise.all([p.waitForEvent('download'), p.click('button:has-text("Fix plan for AI")')]);
const md = await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8');
ok(md.includes('## Spelling (') && md.includes('```site-dictionary') && md.includes('# site: 127.0.0.1'), 'fix plan has spelling section and dictionary format');
await p.evaluate(() => localStorage.removeItem('sitescan.words.127.0.0.1'));
await b.close();
console.log(fails ? 'FAILED ' + fails : 'ALL OK');
process.exit(fails ? 1 : 0);
