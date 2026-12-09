// Checks what the scan does with another company's part of a page: a style file
// loaded from another website, and a tool in a frame. Both must be reported apart
// from the site's own problems, outside the score, with an email ready to copy.
// Self-contained: node test/vendor-check.mjs   (run `npm run build` first)
import { join } from 'node:path';
import { here, serve, staticSite, serveApp, scan, findings, want, done } from './lib.mjs';

const APP = 8844;
const SITE = 8845;
const root = join(here, 'sample-vendor');

await serveApp(APP);
// One server, three names: the site itself and two other companies.
await serve(SITE, staticSite(join(root, 'site'), SITE, { folderFor: (host) => (/-vendor\.localhost$/.test(host) ? join(root, 'vendor') : undefined) }));

const KIT = `http://styles-vendor.localhost:${SITE}/kit.css`;
const { report, extra, errors } = await scan(APP, `http://shop.localhost:${SITE}/`, {}, {
  after: async (page) => {
    const mails = {};
    // Another company's code cannot be fixed by the owner: it sits under "Needs manual review".
    await page.click('.tabs button:has-text("Needs manual review")');
    mails.tag = await page.locator('.problem', { hasText: 'Code mistakes in a style file from another company' }).locator('.tag-vendor').innerText().catch(() => '');
    for (const [key, title] of [['css', 'Code mistakes in a style file from another company'], ['frame', 'Part of the page comes from another website']]) {
      const row = page.locator('.problem', { hasText: title }).first();
      if (!(await row.count())) { mails[key] = 'row not on the screen'; continue; }
      await row.locator('.problem-head').click();
      mails[key] = await row.locator('.vendor-mails').innerText({ timeout: 5000 }).catch(() => 'no email block');
      mails[key + 'Text'] = await row.locator('.vendor-list pre').first().textContent().catch(() => '');
      mails[key + 'Button'] = await row.locator('button:has-text("Copy email")').count();
      if (key === 'css') {
        // A picture of the email box, for a person to look at (not kept in git).
        await row.locator('.vendor-list summary').first().click();
        await row.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(here, 'shots', 'vendor-email.png') }).catch(() => {});
      }
    }
    return mails;
  },
});

want(errors.length === 0, 'no script errors in the app', errors);

const other = findings(report, 'std-css-other-company');
want(other.length === 3 && other.every((l) => l.includes(' | review | ') && l.includes(KIT + ', line ')), "the other company's style file: 3 mistakes, each marked for review with the file and line", other);
want(['paddding', 'heavy', '.kit-row..wide'].every((w) => other.some((l) => l.includes(w))), 'they are the misspelled property, the bad value and the broken selector', other);
want(!other.some((l) => /box-shadow|backdrop/.test(l)), "that company's choices (an old prefix, a newer feature) are not called mistakes", other);

const all = report.pages.flatMap((pg) => pg.issues.flatMap((i) => i.nodes.map((n) => i.rule + ' | ' + i.kind + ' | ' + (n.note ?? ''))));
const own = all.filter((l) => l.includes('own.css'));
want(own.length === 1 && own[0].startsWith('std-css-unknown-property | violation'), "the site's own style file is still reported the normal way", own);
want(!all.some((l) => !l.startsWith('std-css-other-company') && l.includes('kit.css, line')), "nothing from the other company's file counts as the site's own problem", all.filter((l) => l.includes('kit.css')));

want(extra.tag === "Another company's code", 'the finding is labelled as another company\'s code', extra.tag);
want(extra.cssButton === 1 && /styles-vendor\.localhost:8845/.test(extra.css) && /3 mistakes in 1 style file/.test(extra.css), 'the report offers one email for the style company', extra.css);
want(/^Subject: Code mistakes in your style file \(used on shop\.localhost:8845\)/.test(extra.cssText) && extra.cssText.includes(KIT) && /Line 2: .*paddding/.test(extra.cssText) && /Line 4: /.test(extra.cssText), 'the email names the file and each line', extra.cssText);
want(extra.frameButton === 1 && /bookings-vendor\.localhost/.test(extra.frame), 'the report offers one email for the booking tool company', extra.frame);
want(/WCAG 2\.2 level AA/.test(extra.frameText) && extra.frameText.includes(`http://shop.localhost:${SITE}/`), 'that email asks for the accessibility report and names the page', extra.frameText);

await done();
