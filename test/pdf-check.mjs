// Checks the PDF files a page links to, on test/sample-pdf (a made-up quilt shop):
// each linked PDF is downloaded once and checked for tags, a language, a title and real text.
// The PDF bytes are built right here (no binary files in git), including one with its
// objects packed inside a compressed object stream, one locked, and one that is really a web page.
// Self-contained: starts its own servers on ports 8839-8840. Run `npm run build` first.
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { here, serve, serveApp, staticSite, scan, findings, want, done } from './lib.mjs';

const APP = 8839, SITE = 8840;
const L = (s) => Buffer.from(s, 'latin1');

/** A small PDF. `packed` puts the catalog, info and page inside a compressed object stream. */
function makePdf({ tagged = false, lang = false, title = false, font = false, encrypt = false, packed = false }) {
  const catalog = `<< /Type /Catalog /Pages 2 0 R${tagged ? ' /MarkInfo << /Marked true >> /StructTreeRoot 6 0 R' : ''}${lang ? ' /Lang (en-US)' : ''} >>`;
  const info = `<< ${title ? '/Title (Price list) ' : ''}/Producer (test) >>`;
  const page = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << ${font ? '/Font << /F1 4 0 R >>' : ''} >> >>`;
  const parts = [L('%PDF-1.5\n')];
  const obj = (n, body) => parts.push(L(`${n} 0 obj\n${body}\nendobj\n`));
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  if (font) obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  if (packed) {
    const bodies = [catalog, page, info];
    const nums = [1, 3, 5];
    let offset = 0;
    const header = nums.map((n, i) => { const h = `${n} ${offset} `; offset += bodies[i].length + 1; return h; }).join('');
    const data = deflateSync(L(header + '\n' + bodies.join('\n')));
    parts.push(L(`7 0 obj\n<< /Type /ObjStm /N 3 /First ${header.length + 1} /Filter /FlateDecode /Length ${data.length} >>\nstream\n`), data, L('\nendstream\nendobj\n'));
  } else {
    obj(1, catalog);
    obj(3, page);
    obj(5, info);
  }
  parts.push(L(`trailer\n<< /Root 1 0 R /Info 5 0 R${encrypt ? ' /Encrypt 9 0 R' : ''} >>\n%%EOF\n`));
  return Buffer.concat(parts);
}

const FILES = {
  'good.pdf': makePdf({ tagged: true, lang: true, title: true, font: true }),
  'good-packed.pdf': makePdf({ tagged: true, lang: true, title: true, font: true, packed: true }),
  'untagged.pdf': makePdf({ lang: true, title: true, font: true }),
  'scan.pdf': makePdf({ tagged: true, lang: true, title: true }),
  'bare.pdf': makePdf({ tagged: true, font: true }),
  'locked.pdf': makePdf({ tagged: true, lang: true, title: true, font: true, encrypt: true }),
  // Built to make a careless reader hunt for closing brackets for hours: 2 MB of openers with
  // no closers. It has no fonts, so the right answer is "a picture of text", fast.
  'slow.pdf': Buffer.concat([L('%PDF-1.4\n'), L('/Title ( /Lang ( /MarkInfo<< <dc:title> '.repeat(52000)), L('\n%%EOF\n')]),
  // Its packed part is damaged, so what is inside cannot be seen: it must not be called
  // "no tags" or "a picture of text".
  'damaged.pdf': Buffer.concat([L('%PDF-1.5\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n7 0 obj\n<< /Type /ObjStm /N 3 /First 12 /Filter /FlateDecode /Length 24 >>\nstream\n'), L('this is not zlib data!!!'), L('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')]),
};

const route = async (req, res, url) => {
  const name = url.pathname.slice(1);
  if (name === 'fake.pdf') { res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'text/html' }).end('<!doctype html><title>Not a PDF</title><p>Moved.</p>'); return true; }
  if (!FILES[name]) return false;
  res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': 'application/pdf' }).end(FILES[name]);
  return true;
};

await serveApp(APP);
await serve(SITE, staticSite(join(here, 'sample-pdf'), SITE, { route }));

const RULES = ['pdf-image-only', 'pdf-not-tagged', 'pdf-no-language', 'pdf-no-title'];
const NAMES = ['good', 'good-packed', 'untagged', 'scan', 'bare', 'locked', 'damaged', 'slow', 'fake'];
const addr = `http://localhost:${SITE}/`;

const t0 = Date.now();
const { report, errors } = await scan(APP, addr, { sitemap: false });
const took = Date.now() - t0;
want(!errors.length, 'no errors in the app while scanning', errors);
want(took < 30000, `a PDF built to be slow to read does not hold up the scan (whole scan took ${took} ms)`);
/** The PDF rules that hit one file, and whether its generic "check this PDF" note is still there. */
const hits = (r, name) => RULES.filter((rule) => findings(r, rule).some((l) => l.includes(`/${name}.pdf:`)));
const review = (r, name) => findings(r, 'a11y-pdf-link').some((l) => l.includes(`/${name}.pdf`));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

for (const [name, expect, kept] of [
  ['good', [], false],
  ['good-packed', [], false],
  ['untagged', ['pdf-not-tagged'], false],
  ['scan', ['pdf-image-only'], false],
  ['bare', ['pdf-no-language', 'pdf-no-title'], false],
  ['locked', [], true],
  ['damaged', [], true],
  ['slow', ['pdf-image-only'], false],
  ['fake', [], true],
]) {
  want(same(hits(report, name), expect), `${name}.pdf gets ${expect.join(' + ') || 'no PDF finding'}`, hits(report, name));
  want(review(report, name) === kept, `${name}.pdf ${kept ? 'keeps' : 'loses'} its "check this PDF" note`, findings(report, 'a11y-pdf-link'));
}

const off = (await scan(APP, addr, { sitemap: false, pdfs: false })).report;
want(RULES.every((r) => findings(off, r).length === 0), 'with "Check PDF files" off there are no PDF findings', RULES.flatMap((r) => findings(off, r)));
want(NAMES.every((n) => review(off, n)), 'with it off all nine "check this PDF" notes are there', findings(off, 'a11y-pdf-link'));

await done();
