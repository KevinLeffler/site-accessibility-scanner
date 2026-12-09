// Makes a pretend 5,000-page report (shared header/footer problems on every page plus a few
// unique ones), opens it in the browser preview, and reports the stored size and load time.
import { chromium } from 'playwright';
import { writeFileSync, statSync } from 'node:fs';
const rule = (id, title) => ({ rule: id, category: 'accessibility', kind: 'violation', title, why: 'Why text '.repeat(8), fix: 'Fix text '.repeat(10), standards: ['WCAG 2.0 A 1.1.1', 'Section 508', 'WCAG 3 draft: Image alternatives: image alternatives available'], wcagLevel: 'A', source: 'axe-core', helpUrl: 'https://dequeuniversity.com/rules/axe/4.14/' + id });
const shared = Array.from({ length: 15 }, (_, i) => ({ ...rule('rule-' + i, 'Shared problem ' + i), severity: 'serious', nodes: [{ selector: `header .nav > a:nth-of-type(${i})`, html: `<a href="/x${i}"><img src="/icon${i}.svg" class="icon icon-${i}"></a>`, note: 'Element does not have an alt attribute' }] }));
const pages = Array.from({ length: 5000 }, (_, p) => ({
  url: `https://shop.example.com/products/item-${p}`, title: `Item ${p} | Shop`, scannedAt: new Date().toISOString(), status: 200, links: [],
  meta: { description: 'Product ' + p }, stats: { elements: 900, images: 30, links: 200, forms: 2 },
  issues: [...shared, { ...rule('image-alt', 'Image has no alt text'), severity: 'critical', nodes: [{ selector: `#product-${p} img`, html: `<img src="/cdn/shop/files/item-${p}.jpg?v=1787987385&width=720">`, note: 'Element does not have an alt attribute' }] }],
}));
const report = { format: 'site-scan-report', version: 1, id: 'bigtest1', tool: 'test', createdAt: new Date().toISOString(), source: { mode: 'url', target: 'https://shop.example.com/' },
  settings: { maxPages: 5000, wcagLevel: 'AA', categories: ['accessibility'], bestPractices: true, runScripts: false, checkLinks: true }, pages, linkStatus: {}, notes: [] };
writeFileSync('test/big-unpacked.json', JSON.stringify(report));
console.log('old-style (unpacked) report:', (statSync('test/big-unpacked.json').size / 1e6).toFixed(1), 'MB');
const b = await chromium.launch();
const pg = await b.newPage();
await pg.goto('http://127.0.0.1:8801/#/reports');
await pg.waitForSelector('input[type=file]', { state: 'attached' });
const t0 = Date.now();
await pg.locator('input[type=file]').setInputFiles('test/big-unpacked.json');
await pg.waitForSelector('.problem', { timeout: 120000 });
console.log('opened and shown in', ((Date.now() - t0) / 1000).toFixed(1), 's');
const idx = await pg.evaluate(() => JSON.parse(localStorage.getItem('sitescan.index') || '[]').find((r) => r.id === 'bigtest1'));
console.log('stored (packed) size:', (idx.sizeBytes / 1e6).toFixed(2), 'MB before compression');
const t1 = Date.now();
await pg.reload();
await pg.waitForSelector('.problem', { timeout: 120000 });
console.log('reopened from storage in', ((Date.now() - t1) / 1000).toFixed(1), 's');
await b.close();
