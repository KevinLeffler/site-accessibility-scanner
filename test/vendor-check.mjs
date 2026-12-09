// Checks what the scan does with another company's part of a page: a style file
// loaded from another website, and a tool in a frame. Both count in the score like any
// other problem (visitors meet them on the owner's site), but they are marked as another
// company's code, and the report has an email for each company, ready to copy.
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
const TOOL = "In the tool from bookings-vendor.localhost (another company's code)";

/** Opens one finding on the report screen and reads its label and its email. */
async function look(page, title) {
  const row = (typeof title === 'string' ? page.locator('.problem', { hasText: title }) : page.locator('.problem', { has: page.locator('.tag-vendor'), hasText: title })).first();
  if (!(await row.count())) return { missing: true };
  await row.locator('.problem-head').click();
  return {
    tag: await row.locator('.tag-vendor').innerText().catch(() => ''),
    box: await row.locator('.vendor-mails').innerText({ timeout: 5000 }).catch(() => 'no email block'),
    text: (await row.locator('.vendor-list pre').first().textContent().catch(() => '')) ?? '',
    buttons: await row.locator('button:has-text("Copy email")').count(),
    row,
  };
}

const { report, extra, errors } = await scan(APP, `http://shop.localhost:${SITE}/`, {}, {
  after: async (page) => {
    const out = {};
    // Both count as problems now, so they are on the first tab.
    out.css = await look(page, 'Code mistakes in a style file from another company');
    if (out.css.row) {
      // A picture of the email box, for a person to look at (not kept in git).
      await out.css.row.locator('.vendor-list summary').first().click();
      await out.css.row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(here, 'shots', 'vendor-email.png') }).catch(() => {});
    }
    out.button = await look(page, /button/i); // the labelled finding about buttons, whatever its exact title
    if (out.button.row) {
      await out.button.row.locator('.vendor-list summary').first().click();
      await out.button.row.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(here, 'shots', 'vendor-tool.png') }).catch(() => {});
    }
    await page.click('.tabs button:has-text("Needs manual review")');
    out.frame = await look(page, 'Part of the page comes from another website');
    for (const k of Object.keys(out)) delete out[k].row;
    return out;
  },
});

want(errors.length === 0, 'no script errors in the app', errors);

// ---- the style file ----
const other = findings(report, 'std-css-other-company');
want(other.length === 3 && other.every((l) => l.includes(' | violation | ') && l.includes(KIT + ', line ')), "the other company's style file: 3 mistakes, counted as problems, each with the file and line", other);
want(['paddding', 'heavy', '.kit-row..wide'].every((w) => other.some((l) => l.includes(w))), 'they are the misspelled property, the bad value and the broken selector', other);
want(!other.some((l) => /box-shadow|backdrop|zoom|alpha|hand|behavior|_height/.test(l)), "that company's choices (old-browser tricks, a newer feature) are not called mistakes", other);

const all = report.pages.flatMap((pg) => pg.issues.flatMap((i) => i.nodes.map((n) => i.rule + ' | ' + i.kind + ' | ' + (n.note ?? ''))));
const own = all.filter((l) => l.includes('own.css'));
want(own.length === 1 && own[0].startsWith('std-css-unknown-property | violation'), "the site's own style file is still reported the normal way", own);
want(!all.some((l) => !l.startsWith('std-css-other-company') && l.includes('kit.css, line')), "the other company's file is only reported under its own heading", all.filter((l) => l.includes('kit.css')));

want(extra.css.tag === "Another company's code", 'the finding is labelled as another company\'s code', extra.css);
want(extra.css.buttons === 1 && /styles-vendor\.localhost:8845/.test(extra.css.box) && /3 mistakes in 1 style file/.test(extra.css.box), 'the report offers one email for the style company', extra.css.box);
want(/^Subject: Code mistakes in your style file \(used on shop\.localhost:8845\)/.test(extra.css.text) && extra.css.text.includes(KIT) && /Line 2: .*paddding/.test(extra.css.text) && /Line 4: /.test(extra.css.text), 'the email names the file and each line', extra.css.text);

// ---- the tool in a frame ----
const inTool = all.filter((l) => l.includes(TOOL));
want(inTool.some((l) => l.startsWith('button-name | violation')) && inTool.some((l) => l.startsWith('image-alt | violation')), 'the scan looked inside the booking tool: the button with no name and the picture with no text are problems', inTool);
want(!inTool.some((l) => /^(document-title|landmark-one-main|page-has-heading-one|region|bypass) /.test(l)), 'rules about a whole page are not used on a tool in a frame', inTool);
want(!all.some((l) => l.includes('in-hidden') || l.includes('chat-spinner')) && inTool.filter((l) => l.startsWith('image-alt')).length === 2, // the booking tool's picture, once for each of the two pages that show the tool
  'a frame nobody sees is not opened, and a tool that builds itself with scripts is not judged', all.filter((l) => l.startsWith('image-alt')));
const byHand = findings(report, 'a11y-frame-not-checked');
want(byHand.length === 3 && byHand.some((l) => /bookings-vendor.*The scan opened it and found 2 problems/.test(l)) && byHand.some((l) => /chat-vendor.*builds itself with scripts/.test(l)), 'the "check it by hand" list says what the scan did with each tool', byHand);
const where = findings(report, 'button-name');
const titles = ['button-name', 'image-alt'].map((r) => report.pages.flatMap((pg) => pg.issues).find((i) => i.rule === r)?.title ?? 'missing ' + r);
want(where.length === 2 && where[1].includes('menu.html') && where[0].startsWith(`http://shop.localhost:${SITE}/ | violation | `) && where[0].includes(' >> .bk-next') && where[0].includes('iframe'), 'the finding sits on each page that shows the tool, and points into the frame', where);
want(extra.button.tag === "Another company's code" && extra.button.buttons === 1, 'that finding is labelled, and has the email for the tool company', extra.button);
want(/^Subject: Accessibility problems in your tool on shop\.localhost:8845/.test(extra.button.text) && /found 2 accessibility problems/.test(extra.button.text) && titles.every((t) => extra.button.text.includes(t)), 'the email lists what was found inside the tool, once, though two pages show the tool', extra.button.text);
want(extra.frame.buttons === 2 && /bookings-vendor\.localhost/.test(extra.frame.box) && /2 problems found inside its tool/.test(extra.frame.box), 'the "check this tool by hand" note stays, with the same email', extra.frame.box);
want(/WCAG 2\.2 level AA/.test(extra.frame.text) && extra.frame.text.includes(`http://shop.localhost:${SITE}/`), 'the email asks for the accessibility report and names the page', extra.frame.text);

await done();
